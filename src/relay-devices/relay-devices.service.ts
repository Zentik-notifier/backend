import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { MoreThan, Repository } from 'typeorm';
import { ServerSettingType } from '../entities/server-setting.entity';
import {
  EventTrackingService,
  RelayDeviceEventInfo,
} from '../events/event-tracking.service';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import {
  APP_ATTEST_VERIFIER,
  AppAttestUnavailableError,
  AppAttestVerifier,
} from './app-attest.verifier';
import {
  RegisterRelayDeviceDto,
  RelayChallengeDto,
  RelayRegisteredDto,
} from './dto/relay-devices.dto';
import { RelayChallenge } from './relay-challenge.entity';
import { canonicalAssertion, canonicalRegistration } from './relay-canonical';
import {
  generateRelayCredential,
  hashRelayCredential,
} from './relay-credential.util';
import {
  RELAY_CHALLENGE_BYTES,
  RELAY_CHALLENGE_TTL_MS,
  RELAY_ENVIRONMENT,
  RELAY_PLATFORM_IOS,
  RelayRevokeSource,
} from './relay-devices.constants';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

/**
 * Operational notes:
 * - `hubId` is chosen by the caller (the phone relays what its hub said), so
 *   blocking or limiting a hub is a SOFT control: an abuser can register under
 *   a new hubId. Per-device limits, revoke and the App Attest requirement are
 *   the hard controls.
 * - The per-IP throttles key on the client IP; they are only meaningful when
 *   the server's `trust proxy` / RateLimitTrustProxyEnabled matches the real
 *   proxy chain, otherwise every client looks like the proxy (or can spoof
 *   X-Forwarded-For).
 */

/** What the controller extracts from the HTTP request. */
export interface RelayRequestContext {
  method: string;
  /** Request pathname without the query string. */
  path: string;
  rawBody?: Buffer;
  /** `X-Relay-Challenge` header. */
  challenge?: string;
  /** `X-Relay-Assertion` header (base64). */
  assertion?: string;
  /** Parsed `Authorization: Bearer rdc_…`, if any. */
  bearer?: string | null;
}

const PG_UNIQUE_VIOLATION = '23505';

export interface RelayTokenPatch {
  apnsToken?: string;
  voipToken?: string | null;
  pushToTalkToken?: string | null;
  watchVoipToken?: string | null;
  widgetToken?: string | null;
  appVersion?: string;
}

@Injectable()
export class RelayDevicesService {
  private readonly logger = new Logger(RelayDevicesService.name);

  constructor(
    @InjectRepository(RelayDevice)
    private readonly devices: Repository<RelayDevice>,
    @InjectRepository(RelayChallenge)
    private readonly challenges: Repository<RelayChallenge>,
    @InjectRepository(RelayHub)
    private readonly hubs: Repository<RelayHub>,
    private readonly settings: ServerSettingsService,
    private readonly events: EventTrackingService,
    @Inject(APP_ATTEST_VERIFIER) private readonly verifier: AppAttestVerifier,
  ) {}

  async isEnabled(): Promise<boolean> {
    return this.settings.getBooleanValue(
      ServerSettingType.RelayDevicesEnabled,
      false,
    );
  }

  async createChallenge(): Promise<RelayChallengeDto> {
    const id = randomBytes(RELAY_CHALLENGE_BYTES).toString('base64url');
    const expiresAt = new Date(Date.now() + RELAY_CHALLENGE_TTL_MS);
    await this.challenges.save(this.challenges.create({ id, expiresAt }));
    return { challenge: id, expiresAt: expiresAt.toISOString() };
  }

  async deleteExpiredChallenges(now: Date = new Date()): Promise<number> {
    const res = await this.challenges
      .createQueryBuilder()
      .delete()
      .where('"expiresAt" < :now', { now })
      .execute();
    return res.affected ?? 0;
  }

  /** Single use: a challenge that was seen once is gone, valid or not. */
  private async consumeChallenge(
    challenge: string | undefined,
  ): Promise<boolean> {
    if (!challenge) {
      return false;
    }
    const res = await this.challenges.delete({
      id: challenge,
      expiresAt: MoreThan(new Date()),
    });
    return res.affected === 1;
  }

  async register(
    dto: RegisterRelayDeviceDto,
    clientIp: string,
  ): Promise<RelayRegisteredDto> {
    if (!(await this.settings.isAllowedPushAppId(dto.appId))) {
      throw new ForbiddenException('appId is not allowed');
    }
    const hubId = dto.hubId ?? null;
    if (hubId && (await this.hubs.findOne({ where: { hubId } }))?.blocked) {
      throw new ForbiddenException('hub is blocked');
    }
    const teamId = await this.settings.getStringValue(
      ServerSettingType.ApnTeamId,
    );
    if (!teamId) {
      throw new ServiceUnavailableException('relay is not configured');
    }

    if (!(await this.consumeChallenge(dto.challenge))) {
      throw new UnauthorizedException('invalid or expired challenge');
    }

    if (await this.devices.findOne({ where: { attestKeyId: dto.keyId } })) {
      throw new ConflictException('key is already registered');
    }

    let verified;
    try {
      verified = await this.verifier.verifyAttestation({
        attestation: Buffer.from(dto.attestation, 'base64'),
        challenge: canonicalRegistration({
          challenge: dto.challenge,
          appId: dto.appId,
          hubId,
          apnsToken: dto.apnsToken,
        }),
        keyId: dto.keyId,
        bundleIdentifier: dto.appId,
        teamIdentifier: teamId,
      });
    } catch (error) {
      if (error instanceof AppAttestUnavailableError) {
        throw new ServiceUnavailableException('attestation unavailable');
      }
      this.logger.warn(`attestation refused: ${(error as Error).message}`);
      throw new UnauthorizedException('attestation refused');
    }
    if (verified.environment !== RELAY_ENVIRONMENT) {
      throw new UnauthorizedException('attestation refused');
    }

    const credential = generateRelayCredential();
    const device = this.devices.create({
      platform: RELAY_PLATFORM_IOS,
      appId: dto.appId,
      environment: RELAY_ENVIRONMENT,
      apnsToken: dto.apnsToken,
      attestKeyId: dto.keyId,
      attestPublicKey: verified.publicKey,
      attestCounter: 0,
      attestReceipt: verified.receipt,
      credentialHash: credential.hash,
      credentialPrefix: credential.prefix,
      hubId,
      appVersion: dto.appVersion ?? null,
      tokenKind: 'apns',
      status: 'active',
      createdIpHash: await this.hashIp(clientIp),
    });

    let saved: RelayDevice;
    try {
      saved = await this.devices.save(device);
    } catch (error) {
      if ((error as { code?: string }).code === PG_UNIQUE_VIOLATION) {
        throw new ConflictException('key is already registered');
      }
      throw error;
    }

    await this.emit(() =>
      this.events.trackRelayDeviceRegistered(saved.id, this.eventInfo(saved)),
    );
    return { relayDeviceId: saved.id, sendCredential: credential.credential };
  }

  /**
   * Updates the alert token and/or the PushKit token. `voipToken: null`
   * withdraws the VoIP token (likewise the push-to-talk and watch tokens); an absent field is left as it is.
   */
  async updateToken(
    id: string,
    patch: RelayTokenPatch,
    ctx: RelayRequestContext,
  ): Promise<{ status: string }> {
    if (
      patch.apnsToken === undefined &&
      patch.voipToken === undefined &&
      patch.pushToTalkToken === undefined &&
      patch.watchVoipToken === undefined &&
      patch.widgetToken === undefined &&
      patch.appVersion === undefined
    ) {
      throw new BadRequestException(
        'apnsToken, voipToken, pushToTalkToken, watchVoipToken, widgetToken or appVersion is required',
      );
    }
    const device = await this.requireDevice(id);
    this.refuseRevoked(device);
    await this.verifyAssertion(device, ctx);

    const changed: string[] = [];
    const update: Partial<RelayDevice> = { lastSeenAt: new Date() };
    // Only a fresh alert token revives a gone device.
    const reactivated =
      patch.apnsToken !== undefined && device.status === 'gone';
    if (patch.apnsToken !== undefined) {
      update.status = 'active';
      update.apnsToken = patch.apnsToken;
      if (device.apnsToken !== patch.apnsToken) changed.push('token');
    }
    if (patch.voipToken !== undefined) {
      update.voipToken = patch.voipToken;
      if ((device.voipToken ?? null) !== patch.voipToken) {
        changed.push('voipToken');
      }
    }
    if (patch.pushToTalkToken !== undefined) {
      update.pushToTalkToken = patch.pushToTalkToken;
      if ((device.pushToTalkToken ?? null) !== patch.pushToTalkToken) {
        changed.push('pushToTalkToken');
      }
    }
    if (patch.watchVoipToken !== undefined) {
      update.watchVoipToken = patch.watchVoipToken;
      if ((device.watchVoipToken ?? null) !== patch.watchVoipToken) {
        changed.push('watchVoipToken');
      }
    }
    if (patch.widgetToken !== undefined) {
      update.widgetToken = patch.widgetToken;
      if ((device.widgetToken ?? null) !== patch.widgetToken) {
        changed.push('widgetToken');
      }
    }
    if (patch.appVersion !== undefined) {
      update.appVersion = patch.appVersion;
    }
    await this.devices.update(device.id, update);
    if (changed.length > 0 || reactivated) {
      await this.emit(() =>
        this.events.trackRelayDeviceUpdated(
          device.id,
          this.eventInfo(device, { changed }),
        ),
      );
    }
    return { status: 'active' };
  }

  async rotateCredential(
    id: string,
    ctx: RelayRequestContext,
  ): Promise<{ relayDeviceId: string; sendCredential: string }> {
    const device = await this.requireDevice(id);
    this.refuseRevoked(device);
    await this.verifyAssertion(device, ctx);

    const credential = generateRelayCredential();
    await this.devices.update(device.id, {
      credentialHash: credential.hash,
      credentialPrefix: credential.prefix,
      lastSeenAt: new Date(),
    });
    await this.emit(() =>
      this.events.trackRelayDeviceUpdated(device.id, {
        ...this.eventInfo(device, { changed: ['credential'] }),
        credentialPrefix: credential.prefix,
      }),
    );
    return { relayDeviceId: device.id, sendCredential: credential.credential };
  }

  /** Revoke by the phone (assertion) or by the hub (that device's credential). */
  async revoke(
    id: string,
    ctx: RelayRequestContext,
  ): Promise<{ status: string }> {
    const device = await this.requireDevice(id);
    let by: RelayRevokeSource;
    if (ctx.bearer) {
      if (
        !this.sameHash(hashRelayCredential(ctx.bearer), device.credentialHash)
      ) {
        throw new UnauthorizedException('invalid credential');
      }
      by = 'hub';
    } else {
      await this.verifyAssertion(device, ctx);
      by = 'app';
    }
    if (device.status !== 'revoked') {
      await this.markRevoked(device, by);
    }
    return { status: 'revoked' };
  }

  /** Shared by the public revoke, the admin revoke and APNs-gone handling. */
  async markRevoked(device: RelayDevice, by: RelayRevokeSource): Promise<void> {
    await this.devices.update(device.id, {
      status: 'revoked',
      revokedAt: new Date(),
      revokedReason: by,
      apnsToken: '',
      voipToken: null,
      pushToTalkToken: null,
      watchVoipToken: null,
      widgetToken: null,
    });
    await this.emit(() =>
      this.events.trackRelayDeviceRevoked(
        device.id,
        this.eventInfo(device, { by }),
      ),
    );
  }

  async markGone(device: RelayDevice): Promise<void> {
    await this.devices.update(device.id, {
      status: 'gone',
      revokedAt: new Date(),
      revokedReason: 'apns-gone',
    });
    await this.emit(() =>
      this.events.trackRelayDeviceGone(
        device.id,
        this.eventInfo(device, { by: 'apns-gone' }),
      ),
    );
  }

  eventInfo(
    device: RelayDevice,
    extra: Partial<RelayDeviceEventInfo> = {},
  ): RelayDeviceEventInfo {
    return {
      appId: device.appId,
      platform: device.platform,
      environment: device.environment,
      hubId: device.hubId,
      credentialPrefix: device.credentialPrefix,
      ...extra,
    };
  }

  private async requireDevice(id: string): Promise<RelayDevice> {
    const device = await this.devices.findOne({ where: { id } });
    if (!device) {
      throw new NotFoundException();
    }
    return device;
  }

  private refuseRevoked(device: RelayDevice): void {
    if (device.status === 'revoked') {
      throw new ForbiddenException({ status: 'revoked' });
    }
  }

  /**
   * App Attest assertion over the exact request: the challenge is consumed,
   * the signature and appId are verified against the stored key, and the
   * counter must advance (compare-and-set, so a replay loses the race).
   */
  private async verifyAssertion(
    device: RelayDevice,
    ctx: RelayRequestContext,
  ): Promise<void> {
    if (!ctx.assertion || !ctx.challenge) {
      throw new UnauthorizedException('assertion required');
    }
    if (!(await this.consumeChallenge(ctx.challenge))) {
      throw new UnauthorizedException('invalid or expired challenge');
    }
    const teamId = await this.settings.getStringValue(
      ServerSettingType.ApnTeamId,
    );
    if (!teamId) {
      throw new ServiceUnavailableException('relay is not configured');
    }

    let result: { signCount: number };
    try {
      result = await this.verifier.verifyAssertion({
        assertion: Buffer.from(ctx.assertion, 'base64'),
        payload: canonicalAssertion({
          method: ctx.method,
          path: ctx.path,
          challenge: ctx.challenge,
          body: ctx.rawBody,
        }),
        publicKey: device.attestPublicKey,
        bundleIdentifier: device.appId,
        teamIdentifier: teamId,
        signCount: device.attestCounter,
      });
    } catch (error) {
      if (error instanceof AppAttestUnavailableError) {
        throw new ServiceUnavailableException('attestation unavailable');
      }
      this.logger.warn(
        `assertion refused for relay device ${device.id}: ${(error as Error).message}`,
      );
      throw new UnauthorizedException('assertion refused');
    }

    const advanced = await this.devices.update(
      { id: device.id, attestCounter: device.attestCounter },
      { attestCounter: result.signCount, lastSeenAt: new Date() },
    );
    if (advanced.affected !== 1) {
      throw new UnauthorizedException('assertion refused');
    }
  }

  private sameHash(a: string, b: string): boolean {
    const left = Buffer.from(a, 'utf8');
    const right = Buffer.from(b, 'utf8');
    return left.length === right.length && timingSafeEqual(left, right);
  }

  private async hashIp(ip: string): Promise<string> {
    const salt =
      (await this.settings.getStringValue(
        ServerSettingType.ServerStableIdentifier,
      )) ?? '';
    return createHash('sha256').update(`${salt}|${ip}`).digest('hex');
  }

  /** Events are telemetry: a failed write never fails the relay call. */
  private async emit(write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (error) {
      this.logger.warn(`relay event not recorded: ${(error as Error).message}`);
    }
  }
}
