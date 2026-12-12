import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ExternalPlatform } from '../notifications/dto/external-notify.dto';
import type { ExternalNotifyRequestIosDto } from '../notifications/dto/external-notify.dto';
import { IOSPushService, SendResult } from '../notifications/ios-push.service';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import { RelayPushDto } from './dto/relay-devices.dto';
import { hashRelayCredential } from './relay-credential.util';
import { RelayDevice } from './relay-device.entity';
import { RelayDevicesService } from './relay-devices.service';
import { RelayHub } from './relay-hub.entity';
import { RelayLimitsService } from './relay-limits.service';
import { RELAY_VOIP_TOPIC_SUFFIX } from './relay-devices.constants';
import { validateRelayPayload } from './relay-payload.validator';

const GONE_REASONS = ['Unregistered', 'BadDeviceToken'];
const DEFAULT_PRIORITY = 10;

/** True when APNs says this token will never work again (410 / BadDeviceToken). */
export function isApnsTokenGone(result: SendResult): boolean {
  for (const entry of result.results ?? []) {
    const failed = (entry.result?.failed ?? []) as Array<{
      status?: string | number;
      response?: { reason?: string };
    }>;
    for (const f of failed) {
      if (
        Number(f.status) === 410 ||
        GONE_REASONS.includes(f.response?.reason ?? '')
      ) {
        return true;
      }
    }
  }
  return false;
}

function reasonOf(failure: unknown): string | null {
  if (typeof failure !== 'object' || failure === null) return null;
  const response: unknown = (failure as { response?: unknown }).response;
  if (typeof response !== 'object' || response === null) return null;
  const reason: unknown = (response as { reason?: unknown }).reason;
  return typeof reason === 'string' && reason ? reason : null;
}

/** The first APNs reason code in a failed result, if APNs gave one. */
export function apnsFailureReason(result: SendResult): string | null {
  for (const entry of result.results ?? []) {
    const failed: unknown = entry.result?.failed;
    if (!Array.isArray(failed)) continue;
    for (const f of failed) {
      const reason = reasonOf(f);
      if (reason) return reason;
    }
  }
  return null;
}

const FAILURE_REASON_MAX = 64;
const RATE_LIMITED_REASON = 'rate-limited';
const RATE_LIMITED_WRITE_INTERVAL_MS = 60_000;

@Injectable()
export class RelayPushService {
  private readonly logger = new Logger(RelayPushService.name);
  /** Last `rate-limited` history write per device (hot-path throttle). */
  private readonly rateLimitedWrittenAt = new Map<string, number>();

  constructor(
    @InjectRepository(RelayDevice)
    private readonly devices: Repository<RelayDevice>,
    @InjectRepository(RelayHub)
    private readonly hubs: Repository<RelayHub>,
    private readonly relay: RelayDevicesService,
    private readonly limits: RelayLimitsService,
    private readonly settings: ServerSettingsService,
    private readonly ios: IOSPushService,
  ) {}

  /**
   * Sends one push to the device that owns `credential`. The topic and the
   * APNs token come from the stored row, never from the caller.
   */
  async push(
    credential: string,
    dto: RelayPushDto,
  ): Promise<{ status: 'sent' }> {
    const device = await this.devices.findOne({
      where: { credentialHash: hashRelayCredential(credential) },
    });
    if (!device) {
      throw new UnauthorizedException('invalid credential');
    }
    if (device.status === 'revoked') {
      throw new ForbiddenException({ status: 'revoked' });
    }
    if (device.status === 'gone') {
      throw new HttpException(
        { status: 'gone', tokenKind: 'alert' },
        HttpStatus.GONE,
      );
    }

    const hub = device.hubId
      ? await this.hubs.findOne({ where: { hubId: device.hubId } })
      : null;
    if (hub?.blocked) {
      throw new ForbiddenException({ status: 'hub-blocked' });
    }
    if (!(await this.settings.isAllowedPushAppId(device.appId))) {
      throw new ForbiddenException({ status: 'app-not-allowed' });
    }

    const problems = validateRelayPayload(dto.payload, dto.pushType);
    if (problems.length > 0) {
      throw new BadRequestException({ status: 'invalid-payload', problems });
    }

    const voip = dto.pushType === 'voip';
    if (voip && !device.voipToken) {
      // Refused before the limiter: a push that cannot be sent costs no budget.
      this.logger.warn(
        `relay voip push refused for device ${device.id}: no voip token`,
      );
      throw new UnprocessableEntityException({ status: 'no-voip-token' });
    }

    const decision = await this.limits.consume(device, hub);
    if (!decision.allowed) {
      this.recordRateLimited(device);
      throw new HttpException(
        {
          status: 'rate-limited',
          scope: decision.scope,
          retryAfter: decision.retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const request: ExternalNotifyRequestIosDto = {
      platform: ExternalPlatform.IOS,
      deviceData: { token: voip ? (device.voipToken ?? '') : device.apnsToken },
      payload: {
        encrypted: voip
          ? {
              payload: dto.payload,
              priority: DEFAULT_PRIORITY,
              topic: `${device.appId}${RELAY_VOIP_TOPIC_SUFFIX}`,
              pushType: 'voip',
              expiry: dto.expiration,
            }
          : {
              payload: dto.payload,
              priority: dto.priority ?? DEFAULT_PRIORITY,
              topic: device.appId,
            },
      },
    };

    const result = await this.ios.sendPrebuilt(request);
    if (result.success) {
      return { status: 'sent' };
    }

    const reason = apnsFailureReason(result) ?? result.error ?? 'unknown';

    if (isApnsTokenGone(result)) {
      await this.recordFailure(device, reason);
      if (voip) {
        // Only the PushKit token died; the alert token may still be good.
        await this.devices.update(device.id, { voipToken: null });
        throw new HttpException(
          { status: 'gone', tokenKind: 'voip' },
          HttpStatus.GONE,
        );
      }
      await this.relay.markGone(device);
      throw new HttpException(
        { status: 'gone', tokenKind: 'alert' },
        HttpStatus.GONE,
      );
    }

    await this.devices.update(device.id, {
      failedCount: device.failedCount + 1,
      lastFailureAt: new Date(),
      lastFailureReason: reason.slice(0, FAILURE_REASON_MAX),
    });
    this.logger.warn(
      `relay push failed for device ${device.id}: ${result.error ?? 'unknown'}`,
    );
    throw new HttpException(
      { status: 'failed', reason: result.error ?? 'APNs send failed' },
      HttpStatus.BAD_GATEWAY,
    );
  }

  /**
   * Fire-and-forget history write, at most one per device per minute: a
   * client retrying in a loop must not hammer the row, and a failed write
   * must never change the 429 answer.
   */
  private recordRateLimited(device: RelayDevice): void {
    const now = Date.now();
    const last = this.rateLimitedWrittenAt.get(device.id);
    if (last !== undefined && now - last < RATE_LIMITED_WRITE_INTERVAL_MS) {
      return;
    }
    this.rateLimitedWrittenAt.set(device.id, now);
    this.recordFailure(device, RATE_LIMITED_REASON).catch((error: unknown) => {
      this.logger.warn(
        `relay failure history write failed for device ${device.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  /** Failure history only; a success never clears it. */
  private async recordFailure(
    device: RelayDevice,
    reason: string,
  ): Promise<void> {
    await this.devices.update(device.id, {
      lastFailureAt: new Date(),
      lastFailureReason: reason.slice(0, FAILURE_REASON_MAX),
    });
  }
}
