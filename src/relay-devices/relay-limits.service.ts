import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ServerSettingType } from '../entities/server-setting.entity';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import { RELAY_BURST_WINDOW_MS } from './relay-devices.constants';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

/** Effective caps; 0 means unlimited. */
export interface RelayLimits {
  burst: number;
  daily: number;
  monthly: number;
}

export type RelayLimitScope = 'burst' | 'daily' | 'monthly';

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

@Injectable()
export class RelayLimitsService {
  /** Sliding window of recent send times per device (single-node burst guard). */
  private readonly recent = new Map<string, number[]>();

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
    const [burst, daily, monthly] = await Promise.all([
      this.settings.getNumberValue(ServerSettingType.RateLimitRelayBurst, 30),
      this.settings.getNumberValue(ServerSettingType.RateLimitRelayDaily, 1000),
      this.settings.getNumberValue(
        ServerSettingType.RateLimitRelayMonthly,
        20000,
      ),
    ]);
    return {
      burst: device.limitBurst ?? hub?.limitBurst ?? burst ?? 0,
      daily: device.limitDaily ?? hub?.limitDaily ?? daily ?? 0,
      monthly: device.limitMonthly ?? hub?.limitMonthly ?? monthly ?? 0,
    };
  }

  /**
   * Checks the caps for one send attempt and, when allowed, counts it. The
   * caps count attempts, so a failing APNs does not buy a free retry loop.
   */
  async consume(
    device: RelayDevice,
    hub: RelayHub | null,
    now: Date = new Date(),
  ): Promise<RelayLimitDecision> {
    const limits = await this.resolveLimits(device, hub);

    const dayStart = startOfUtcDay(now);
    const monthStart = startOfUtcMonth(now);
    const dayCount =
      device.pushDayStart && device.pushDayStart >= dayStart
        ? device.pushCountDay
        : 0;
    const monthCount =
      device.pushMonthStart && device.pushMonthStart >= monthStart
        ? device.pushCountMonth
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
    if (limits.daily > 0 && dayCount >= limits.daily) {
      const next = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      return {
        allowed: false,
        scope: 'daily',
        retryAfter: secondsUntil(now, next),
      };
    }

    const windowStart = now.getTime() - RELAY_BURST_WINDOW_MS;
    const recent = (this.recent.get(device.id) ?? []).filter(
      (t) => t > windowStart,
    );
    if (limits.burst > 0 && recent.length >= limits.burst) {
      this.recent.set(device.id, recent);
      return {
        allowed: false,
        scope: 'burst',
        retryAfter: secondsUntil(
          now,
          new Date(recent[0] + RELAY_BURST_WINDOW_MS),
        ),
      };
    }
    recent.push(now.getTime());
    this.recent.set(device.id, recent);

    await this.devices.update(device.id, {
      pushCount: device.pushCount + 1,
      pushCountDay: dayCount + 1,
      pushDayStart: dayStart,
      pushCountMonth: monthCount + 1,
      pushMonthStart: monthStart,
      lastPushAt: now,
    });
    return { allowed: true };
  }
}
