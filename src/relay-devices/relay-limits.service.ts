import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ServerSettingType } from '../entities/server-setting.entity';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import {
  RELAY_BURST_WINDOW_MS,
  RELAY_LIVE_ACTIVITY_BURST,
  RELAY_LIVE_ACTIVITY_REFILL_MS,
  RELAY_WIDGET_BURST,
  RELAY_WIDGET_REFILL_MS,
} from './relay-devices.constants';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

/** Effective caps; 0 means unlimited. */
export interface RelayLimits {
  burst: number;
  daily: number;
  monthly: number;
}

/** Server-setting caps before any override; null = setting unreadable. */
export interface GlobalRelayLimits {
  burst: number | null;
  daily: number | null;
  monthly: number | null;
}

export type RelayLimitSource = 'device' | 'hub' | 'global';

/** Where each effective cap comes from; precedence is per field. */
export interface RelayLimitSources {
  burst: RelayLimitSource;
  daily: RelayLimitSource;
  monthly: RelayLimitSource;
}

export interface RelayLimitsResolution {
  limits: RelayLimits;
  source: RelayLimitSources;
}

export type RelayLimitScope =
  | 'burst'
  | 'daily'
  | 'monthly'
  | 'widget'
  | 'live-activity';

/** A token bucket that lives in memory, per process. */
interface RelayBucketShape {
  burst: number;
  refillMs: number;
  scope: RelayLimitScope;
}

type RelayBuckets = Map<string, { tokens: number; at: number }>;

export type RelayLimitDecision =
  | { allowed: true }
  | { allowed: false; scope: RelayLimitScope; retryAfter: number };

function startOfUtcDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

function startOfUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function secondsUntil(now: Date, target: Date): number {
  return Math.max(1, Math.ceil((target.getTime() - now.getTime()) / 1000));
}

/** Params: id, dayStart, monthStart, now, dailyCap, monthlyCap (0 = unlimited). */
export const INCREMENT_UNDER_CAP_SQL = `
UPDATE "relay_devices" SET
  "pushCount" = "pushCount" + 1,
  "pushCountDay" = CASE WHEN "pushDayStart" >= $2::timestamptz THEN "pushCountDay" + 1 ELSE 1 END,
  "pushDayStart" = $2::timestamptz,
  "pushCountMonth" = CASE WHEN "pushMonthStart" >= $3::timestamptz THEN "pushCountMonth" + 1 ELSE 1 END,
  "pushMonthStart" = $3::timestamptz,
  "lastPushAt" = $4::timestamptz
WHERE "id" = $1
  AND ($5::int = 0 OR (CASE WHEN "pushDayStart" >= $2::timestamptz THEN "pushCountDay" ELSE 0 END) < $5::int)
  AND ($6::int = 0 OR (CASE WHEN "pushMonthStart" >= $3::timestamptz THEN "pushCountMonth" ELSE 0 END) < $6::int)
RETURNING "id"`;

@Injectable()
export class RelayLimitsService {
  /** Sliding window of recent send times per device (single-node burst guard). */
  private readonly recent = new Map<string, number[]>();

  /** Walkie sends today per device (in memory, per process). */
  private readonly walkieDay = new Map<
    string,
    { start: number; count: number }
  >();

  /** Widget reload tokens per device (in memory, per process). */
  private readonly widgetBucket: RelayBuckets = new Map();

  /** Live Activity tokens per device (in memory, per process). */
  private readonly liveActivityBucket: RelayBuckets = new Map();

  constructor(
    @InjectRepository(RelayDevice)
    private readonly devices: Repository<RelayDevice>,
    private readonly settings: ServerSettingsService,
  ) {}

  /** device override > hub override > server setting. */
  async resolveLimits(
    device: RelayDevice,
    hub: RelayHub | null,
  ): Promise<RelayLimits> {
    return (await this.resolveLimitsWithSource(device, hub)).limits;
  }

  /** The one precedence implementation; `resolveLimits` is a view of it. */
  async resolveLimitsWithSource(
    device: RelayDevice,
    hub: RelayHub | null,
    globals?: GlobalRelayLimits,
  ): Promise<RelayLimitsResolution> {
    const { burst, daily, monthly } = globals ?? (await this.globalLimits());
    const pick = (
      own: number | null,
      hubValue: number | null | undefined,
      global: number | null,
    ): { value: number; source: RelayLimitSource } => {
      if (own !== null && own !== undefined) {
        return { value: own, source: 'device' };
      }
      if (hubValue !== null && hubValue !== undefined) {
        return { value: hubValue, source: 'hub' };
      }
      return { value: global ?? 0, source: 'global' };
    };
    const b = pick(device.limitBurst, hub?.limitBurst, burst);
    const d = pick(device.limitDaily, hub?.limitDaily, daily);
    const m = pick(device.limitMonthly, hub?.limitMonthly, monthly);
    return {
      limits: { burst: b.value, daily: d.value, monthly: m.value },
      source: { burst: b.source, daily: d.source, monthly: m.source },
    };
  }

  /** The RateLimitRelay* server settings; read once, pass to many devices. */
  async globalLimits(): Promise<GlobalRelayLimits> {
    const [burst, daily, monthly] = await Promise.all([
      this.settings.getNumberValue(ServerSettingType.RateLimitRelayBurst, 30),
      this.settings.getNumberValue(ServerSettingType.RateLimitRelayDaily, 1000),
      this.settings.getNumberValue(
        ServerSettingType.RateLimitRelayMonthly,
        20000,
      ),
    ]);
    return { burst, daily, monthly };
  }

  /**
   * When the limiter currently refuses this device (the latest reset among the
   * caps already reached), else null. Read-only: counts nothing.
   */
  throttledUntil(
    device: RelayDevice,
    limits: RelayLimits,
    now: Date = new Date(),
  ): Date | null {
    const resets: Date[] = [];

    const windowStart = now.getTime() - RELAY_BURST_WINDOW_MS;
    const recent = (this.recent.get(device.id) ?? []).filter(
      (t) => t > windowStart,
    );
    if (limits.burst > 0 && recent.length >= limits.burst) {
      resets.push(new Date(recent[0] + RELAY_BURST_WINDOW_MS));
    }
    const dayStart = startOfUtcDay(now);
    if (
      limits.daily > 0 &&
      device.pushDayStart &&
      device.pushDayStart >= dayStart &&
      device.pushCountDay >= limits.daily
    ) {
      resets.push(new Date(dayStart.getTime() + 24 * 60 * 60 * 1000));
    }
    const monthStart = startOfUtcMonth(now);
    if (
      limits.monthly > 0 &&
      device.pushMonthStart &&
      device.pushMonthStart >= monthStart &&
      device.pushCountMonth >= limits.monthly
    ) {
      resets.push(
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
      );
    }
    if (resets.length === 0) return null;
    return new Date(Math.max(...resets.map((d) => d.getTime())));
  }

  /**
   * Checks the caps for one send attempt and, when allowed, counts it. The
   * caps count attempts, so a failing APNs does not buy a free retry loop.
   *
   * Daily and monthly counters move in ONE atomic UPDATE (window rollover,
   * increment and under-cap guard in the same statement), so concurrent sends
   * cannot overshoot a cap; zero rows updated means the cap was hit.
   * The burst window is an in-memory sliding window: it is per process
   * (single-node) and resets on restart; run one relay node or accept N x burst.
   */
  async consume(
    device: RelayDevice,
    hub: RelayHub | null,
    now: Date = new Date(),
  ): Promise<RelayLimitDecision> {
    const limits = await this.resolveLimits(device, hub);

    const windowStart = now.getTime() - RELAY_BURST_WINDOW_MS;
    const recent = (this.recent.get(device.id) ?? []).filter(
      (t) => t > windowStart,
    );
    this.recent.set(device.id, recent);
    if (limits.burst > 0 && recent.length >= limits.burst) {
      return {
        allowed: false,
        scope: 'burst',
        retryAfter: secondsUntil(
          now,
          new Date(recent[0] + RELAY_BURST_WINDOW_MS),
        ),
      };
    }

    const dayStart = startOfUtcDay(now);
    const monthStart = startOfUtcMonth(now);
    const raw: unknown = await this.devices.query(INCREMENT_UNDER_CAP_SQL, [
      device.id,
      dayStart,
      monthStart,
      now,
      limits.daily,
      limits.monthly,
    ]);
    // pg UPDATE .. RETURNING comes back as [rows, affected] through TypeORM.
    const rows = Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : raw;
    if (Array.isArray(rows) && rows.length === 1) {
      recent.push(now.getTime());
      return { allowed: true };
    }
    return this.capHit(device.id, limits, now, dayStart, monthStart);
  }

  /**
   * The walkie lane's own bucket (planning#1305): a group walkie wakes several devices at once and
   * must never spend the call budget of a doorbell. It keeps its own sliding burst window and its
   * own per-UTC-day count (in memory, per process like the burst window), bounded by the same
   * resolved burst and daily caps. The database counters, and so the monthly cap, are the call
   * lane's and are not touched.
   */
  consumeWalkie(
    device: RelayDevice,
    hub: RelayHub | null,
    limits: RelayLimits,
    now: Date = new Date(),
  ): RelayLimitDecision {
    const key = `walkie:${device.id}`;
    const windowStart = now.getTime() - RELAY_BURST_WINDOW_MS;
    const recent = (this.recent.get(key) ?? []).filter((t) => t > windowStart);
    this.recent.set(key, recent);
    if (limits.burst > 0 && recent.length >= limits.burst) {
      return {
        allowed: false,
        scope: 'burst',
        retryAfter: secondsUntil(
          now,
          new Date(recent[0] + RELAY_BURST_WINDOW_MS),
        ),
      };
    }
    const dayStart = startOfUtcDay(now);
    const day = this.walkieDay.get(device.id);
    const count = day && day.start >= dayStart.getTime() ? day.count : 0;
    if (limits.daily > 0 && count >= limits.daily) {
      return {
        allowed: false,
        scope: 'daily',
        retryAfter: secondsUntil(
          now,
          new Date(dayStart.getTime() + 24 * 60 * 60 * 1000),
        ),
      };
    }
    this.walkieDay.set(device.id, {
      start: dayStart.getTime(),
      count: count + 1,
    });
    recent.push(now.getTime());
    return { allowed: true };
  }

  /**
   * The widget reload bucket (planning#1443): a token bucket of its own, `RELAY_WIDGET_BURST` deep,
   * one token back every `RELAY_WIDGET_REFILL_MS`, per device and in memory like the walkie one. It
   * takes no resolved limits (no device/hub/global override covers it) and touches neither the
   * alert/call counters nor the walkie window.
   */
  consumeWidget(
    device: RelayDevice,
    now: Date = new Date(),
  ): RelayLimitDecision {
    return this.takeFrom(this.widgetBucket, device.id, now, {
      burst: RELAY_WIDGET_BURST,
      refillMs: RELAY_WIDGET_REFILL_MS,
      scope: 'widget',
    });
  }

  /**
   * The Live Activity bucket (planning#1596): updates must never spend the doorbell's or the
   * alerts' budget, nor the widgets'. Same shape as the widget one, its own size. A start, which
   * shows an alert, also goes through `consume` (`RelayPushService.consumeFor`).
   */
  consumeLiveActivity(
    device: RelayDevice,
    now: Date = new Date(),
  ): RelayLimitDecision {
    return this.takeFrom(this.liveActivityBucket, device.id, now, {
      burst: RELAY_LIVE_ACTIVITY_BURST,
      refillMs: RELAY_LIVE_ACTIVITY_REFILL_MS,
      scope: 'live-activity',
    });
  }

  private takeFrom(
    buckets: RelayBuckets,
    key: string,
    now: Date,
    { burst, refillMs, scope }: RelayBucketShape,
  ): RelayLimitDecision {
    const at = now.getTime();
    const bucket = buckets.get(key);
    const elapsed = bucket ? Math.max(0, at - bucket.at) : 0;
    const refilled = bucket
      ? Math.min(burst, bucket.tokens + elapsed / refillMs)
      : burst;
    if (refilled < 1) {
      buckets.set(key, { tokens: refilled, at });
      return {
        allowed: false,
        scope,
        retryAfter: Math.max(1, Math.ceil(((1 - refilled) * refillMs) / 1000)),
      };
    }
    buckets.set(key, { tokens: refilled - 1, at });
    return { allowed: true };
  }

  /** Which cap stopped the send (re-read, so the answer is current). */
  private async capHit(
    id: string,
    limits: RelayLimits,
    now: Date,
    dayStart: Date,
    monthStart: Date,
  ): Promise<RelayLimitDecision> {
    const fresh = await this.devices.findOne({ where: { id } });
    const monthCount =
      fresh?.pushMonthStart && fresh.pushMonthStart >= monthStart
        ? fresh.pushCountMonth
        : 0;
    if (limits.monthly > 0 && monthCount >= limits.monthly) {
      const next = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
      );
      return {
        allowed: false,
        scope: 'monthly',
        retryAfter: secondsUntil(now, next),
      };
    }
    const next = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    return {
      allowed: false,
      scope: 'daily',
      retryAfter: secondsUntil(now, next),
    };
  }
}
