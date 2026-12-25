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
import type {
  ExternalApnsPrebuiltVariantDto,
  ExternalNotifyRequestIosDto,
} from '../notifications/dto/external-notify.dto';
import { IOSPushService, SendResult } from '../notifications/ios-push.service';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import { RelayPushDto } from './dto/relay-devices.dto';
import { hashRelayCredential } from './relay-credential.util';
import { RelayDevice } from './relay-device.entity';
import { RelayDevicesService } from './relay-devices.service';
import { RelayHub } from './relay-hub.entity';
import { RelayLimitDecision, RelayLimitsService } from './relay-limits.service';
import {
  liveActivityIdOf,
  RelayLiveActivitiesService,
} from './relay-live-activities.service';
import {
  readLiveActivityPayload,
  RelayLiveActivityEvent,
} from './relay-live-activity.validator';
import {
  RELAY_LIVE_ACTIVITY_PRIORITIES,
  RELAY_LIVE_ACTIVITY_TOPIC_SUFFIX,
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
  | {
      kind: 'live';
      token: string;
      event: RelayLiveActivityEvent;
      activityId: string;
    }
  | {
      kind: 'refused';
      label: string;
      refusal: string;
      /** Seconds: the refusal is an expected state that passes, not a fault. */
      retryAfter?: number;
    };

type SendableLane = Exclude<PushLane, { kind: 'refused' }>;

/** A start also says which activity it opened, for the updates that follow. */
export type RelayPushAnswer = { status: 'sent'; activityId?: string };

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

/** What the request says around a liveactivity payload; empty for every other push type. */
function liveActivityFieldProblems(dto: RelayPushDto): string[] {
  if (dto.pushType !== 'liveactivity') {
    return dto.activityId === undefined
      ? []
      : ['activityId is only for a liveactivity push'];
  }
  const problems: string[] = [];
  if (!RELAY_LIVE_ACTIVITY_PRIORITIES.some((p) => p === dto.priority)) {
    problems.push('priority must be 5 or 10 on a liveactivity push');
  }
  const event = readLiveActivityPayload(dto.payload)?.event;
  if (event === 'start' && dto.activityId !== undefined) {
    problems.push('activityId is not allowed on a liveactivity start');
  }
  if (event !== undefined && event !== 'start' && !dto.activityId) {
    problems.push(`activityId is required on a liveactivity ${event}`);
  }
  return problems;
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
    private readonly activities: RelayLiveActivitiesService,
  ) {}

  /**
   * Sends one push to the device that owns `credential`. The topic and the
   * APNs token come from the stored row, never from the caller.
   */
  async push(credential: string, dto: RelayPushDto): Promise<RelayPushAnswer> {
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

    const problems = [
      ...validateRelayPayload(dto.payload, dto.pushType),
      ...liveActivityFieldProblems(dto),
    ];
    if (problems.length > 0) {
      throw new BadRequestException({ status: 'invalid-payload', problems });
    }

    const lane =
      dto.pushType === 'liveactivity'
        ? await this.liveLaneOf(device, dto)
        : this.laneOf(device, dto);
    if (lane.kind === 'refused') {
      // Refused before the limiter: a push that cannot be sent costs no budget.
      if (lane.retryAfter !== undefined) {
        throw new UnprocessableEntityException({
          status: lane.refusal,
          retryAfter: lane.retryAfter,
        });
      }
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
        encrypted: this.variantOf(lane, device, dto),
      },
    };

    // The row first: the phone may report the update token before APNs has answered us.
    const isStart = lane.kind === 'live' && lane.event === 'start';
    const opened =
      isStart && (await this.activities.open(device.id, lane.activityId));
    const result = await this.ios.sendPrebuilt(request);
    if (result.success) {
      if (lane.kind !== 'live') return { status: 'sent' };
      if (lane.event === 'end') {
        await this.activities.drop(device.id, lane.activityId);
      }
      if (isStart && !opened) {
        await this.activities.renew(device.id, lane.activityId);
      }
      return { status: 'sent', activityId: lane.activityId };
    }
    // Only the row this start made: a repeat that fails leaves the running activity as it was.
    if (opened && lane.kind === 'live') {
      await this.activities.drop(device.id, lane.activityId);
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
      if (lane.kind === 'live') {
        // Only this activity (or the start token) is over; every other token may still be good.
        const start = lane.event === 'start';
        if (start) {
          await this.devices.update(device.id, {
            liveActivityStartToken: null,
          });
        } else {
          await this.activities.drop(device.id, lane.activityId);
        }
        throw new HttpException(
          {
            status: 'gone',
            tokenKind: start ? 'live-activity-start' : 'live-activity',
          },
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

  /** The APNs request of a lane: its topic, type and priority are never the caller's word alone. */
  private variantOf(
    lane: SendableLane,
    device: RelayDevice,
    dto: RelayPushDto,
  ): ExternalApnsPrebuiltVariantDto {
    if (lane.kind === 'alert') {
      return {
        payload: dto.payload,
        priority: dto.priority ?? DEFAULT_PRIORITY,
        topic: device.appId,
        // R0 (planning#1242): both stay undefined for a hub that sends none, which is
        // exactly what an alert push has always been.
        expiry: dto.expiration,
        collapseId: scopedCollapseId(device, dto.collapseId),
      };
    }
    if (lane.kind === 'live') {
      return {
        payload: dto.payload,
        priority: dto.priority,
        topic: `${device.appId}${RELAY_LIVE_ACTIVITY_TOPIC_SUFFIX}`,
        pushType: 'liveactivity',
        expiry: dto.expiration,
      };
    }
    return {
      payload: dto.payload,
      // A widget reload is never urgent: the caller cannot raise it.
      priority:
        lane.apnsType === 'widgets' ? WIDGET_PRIORITY : DEFAULT_PRIORITY,
      topic: lane.topic,
      pushType: lane.apnsType,
      expiry: dto.expiration,
    };
  }

  /**
   * A start goes to the device's push-to-start token, an update or an end to the token of the
   * activity it names. `activity-pending` is the named answer for "started, but the phone has not
   * reported its token yet": the hub keeps the latest state and asks again after `retryAfter` seconds.
   * `no-activity` is final.
   */
  private async liveLaneOf(
    device: RelayDevice,
    dto: RelayPushDto,
  ): Promise<PushLane> {
    const refused = (refusal: string): PushLane => ({
      kind: 'refused',
      label: 'liveactivity',
      refusal,
    });
    if (dto.tokenKind !== undefined) return refused('invalid-token-kind');
    const read = readLiveActivityPayload(dto.payload);
    if (read?.event === 'start' && read.sealedAttributes !== null) {
      return device.liveActivityStartToken
        ? {
            kind: 'live',
            token: device.liveActivityStartToken,
            event: 'start',
            activityId: liveActivityIdOf(read.sealedAttributes),
          }
        : refused('no-live-start-token');
    }
    if (!read || dto.activityId === undefined) return refused('no-activity');
    const known = await this.activities.lookup(device.id, dto.activityId);
    if (known.kind === 'ready') {
      return {
        kind: 'live',
        token: known.token,
        event: read.event,
        activityId: dto.activityId,
      };
    }
    return known.kind === 'pending'
      ? {
          kind: 'refused',
          label: 'liveactivity',
          refusal: 'activity-pending',
          retryAfter: known.retryAfter,
        }
      : refused('no-activity');
  }

  /**
   * The bucket a lane spends: alert and call pushes the call budget, walkie, widget and Live Activity
   * their own. A Live Activity start shows a readable alert, so it spends the call budget as well, and
   * its own bucket first: a hub that repeats a start in a loop cannot use up the doorbell's caps.
   */
  private async consumeFor(
    lane: SendableLane,
    device: RelayDevice,
    hub: RelayHub | null,
  ): Promise<RelayLimitDecision> {
    if (lane.kind === 'live') {
      const own = this.limits.consumeLiveActivity(device);
      return own.allowed && lane.event === 'start'
        ? this.limits.consume(device, hub)
        : own;
    }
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
