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
import { createHash } from 'crypto';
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
import { RelayLimitDecision, RelayLimitsService } from './relay-limits.service';
import {
  RELAY_PTT_TOPIC_SUFFIX,
  RELAY_VOIP_TOPIC_SUFFIX,
  RELAY_WATCH_APP_SUFFIX,
  RELAY_WIDGETS_TOPIC_SUFFIX,
} from './relay-devices.constants';
import { validateRelayPayload } from './relay-payload.validator';

const GONE_REASONS = ['Unregistered', 'BadDeviceToken'];
const DEFAULT_PRIORITY = 10;
/** A widget reload is not urgent: APNs priority 5. */
const WIDGET_PRIORITY = 5;

type PushLane =
  | { kind: 'alert'; token: string }
  | {
      kind: 'special';
      token: string;
      topic: string;
      apnsType: 'voip' | 'pushtotalk' | 'widgets';
      tokenKind: 'voip' | 'pushtotalk' | 'watch-voip' | 'widgets';
      clear: Partial<RelayDevice>;
    }
  | { kind: 'refused'; label: string; refusal: string };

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

/**
 * What APNs sees as `apns-collapse-id`. APNs collapses per app and device token, and two hubs paired
 * with one phone both build ids from small integers, so a raw id would let one hub's push replace the
 * other's. The id is a fixed-length hash of the sending registration (the hub id stored for the
 * credential that authenticated this request, else the registration itself) and the hub's id: stable
 * for the same pair, 43 characters (within APNs' 64 bytes), and never taken from the payload.
 */
export function scopedCollapseId(
  device: Pick<RelayDevice, 'id' | 'hubId'>,
  collapseId: string | undefined,
): string | undefined {
  if (collapseId === undefined) return undefined;
  const sender = device.hubId ?? `device:${device.id}`;
  return createHash('sha256')
    .update(`${sender}\u0000${collapseId}`)
    .digest('base64url');
}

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

    const lane = this.laneOf(device, dto);
    if (lane.kind === 'refused') {
      // Refused before the limiter: a push that cannot be sent costs no budget.
      this.logger.warn(
        `relay ${lane.label} push refused for device ${device.id}: ${lane.refusal}`,
      );
      throw new UnprocessableEntityException({ status: lane.refusal });
    }

    // A walkie wake has its own bucket: a group walkie never spends the call budget.
    const decision = await this.consumeFor(lane, device, hub);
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
      deviceData: { token: lane.token },
      payload: {
        encrypted:
          lane.kind === 'alert'
            ? {
                payload: dto.payload,
                priority: dto.priority ?? DEFAULT_PRIORITY,
                topic: device.appId,
                // R0 (planning#1242): both stay undefined for a hub that sends none, which is
                // exactly what an alert push has always been.
                expiry: dto.expiration,
                collapseId: scopedCollapseId(device, dto.collapseId),
              }
            : {
                payload: dto.payload,
                // A widget reload is never urgent: the caller cannot raise it.
                priority:
                  lane.apnsType === 'widgets'
                    ? WIDGET_PRIORITY
                    : DEFAULT_PRIORITY,
                topic: lane.topic,
                pushType: lane.apnsType,
                expiry: dto.expiration,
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
      if (lane.kind === 'special') {
        // Only this token died; the alert token may still be good.
        await this.devices.update(device.id, lane.clear);
        throw new HttpException(
          { status: 'gone', tokenKind: lane.tokenKind },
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

  /** The bucket a lane spends: alert and call pushes the call budget, walkie and widget their own. */
  private async consumeFor(
    lane: Exclude<PushLane, { kind: 'refused' }>,
    device: RelayDevice,
    hub: RelayHub | null,
  ): Promise<RelayLimitDecision> {
    if (lane.kind === 'special' && lane.tokenKind === 'widgets') {
      return this.limits.consumeWidget(device);
    }
    if (lane.kind === 'special' && lane.tokenKind !== 'voip') {
      // A walkie wake has its own bucket: a group walkie never spends the call budget.
      return this.limits.consumeWalkie(
        device,
        hub,
        await this.limits.resolveLimits(device, hub),
      );
    }
    return this.limits.consume(device, hub);
  }

  /**
   * Which token and APNs topic a push goes to: the alert token by default,
   * the PushKit token for `voip`, the PTChannel token for `pushtotalk`, the
   * Watch app's PushKit token for `voip` with `tokenKind: 'watch-voip'`.
   */
  private laneOf(device: RelayDevice, dto: RelayPushDto): PushLane {
    if (dto.pushType === 'widgets') {
      if (dto.tokenKind !== undefined) {
        return {
          kind: 'refused',
          label: 'widgets',
          refusal: 'invalid-token-kind',
        };
      }
      return device.widgetToken
        ? {
            kind: 'special',
            token: device.widgetToken,
            topic: `${device.appId}${RELAY_WIDGETS_TOPIC_SUFFIX}`,
            apnsType: 'widgets',
            tokenKind: 'widgets',
            clear: { widgetToken: null },
          }
        : { kind: 'refused', label: 'widgets', refusal: 'no-widget-token' };
    }
    if (dto.pushType === 'pushtotalk') {
      if (dto.tokenKind !== undefined) {
        return {
          kind: 'refused',
          label: 'pushtotalk',
          refusal: 'invalid-token-kind',
        };
      }
      return device.pushToTalkToken
        ? {
            kind: 'special',
            token: device.pushToTalkToken,
            topic: `${device.appId}${RELAY_PTT_TOPIC_SUFFIX}`,
            apnsType: 'pushtotalk',
            tokenKind: 'pushtotalk',
            clear: { pushToTalkToken: null },
          }
        : { kind: 'refused', label: 'pushtotalk', refusal: 'no-ptt-token' };
    }
    if (dto.pushType === 'voip' && dto.tokenKind === 'watch-voip') {
      return device.watchVoipToken
        ? {
            kind: 'special',
            token: device.watchVoipToken,
            topic: `${device.appId}${RELAY_WATCH_APP_SUFFIX}${RELAY_VOIP_TOPIC_SUFFIX}`,
            apnsType: 'voip',
            tokenKind: 'watch-voip',
            clear: { watchVoipToken: null },
          }
        : { kind: 'refused', label: 'watch voip', refusal: 'no-watch-token' };
    }
    if (dto.tokenKind !== undefined) {
      return {
        kind: 'refused',
        label: 'alert',
        refusal: 'invalid-token-kind',
      };
    }
    if (dto.pushType === 'voip') {
      return device.voipToken
        ? {
            kind: 'special',
            token: device.voipToken,
            topic: `${device.appId}${RELAY_VOIP_TOPIC_SUFFIX}`,
            apnsType: 'voip',
            tokenKind: 'voip',
            clear: { voipToken: null },
          }
        : { kind: 'refused', label: 'voip', refusal: 'no-voip-token' };
    }
    return { kind: 'alert', token: device.apnsToken };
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
