import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { UsersService } from '../users/users.service';
import {
  CLIENT_METRIC_MESSAGE_MAX,
  ClientMetricsInput,
} from './dto/client-metrics.dto';

export const CLIENT_METRICS_MAX_PER_HOUR = 60;
export const CLIENT_METRICS_WINDOW_MS = 60 * 60 * 1000;

/**
 * Receives client telemetry. Each accepted report becomes one structured log
 * line; there is no fitting event type, so nothing is stored. The per-device
 * limit is a sliding window kept in memory (per process, reset on restart).
 */
@Injectable()
export class ClientMetricsService {
  private readonly logger = new Logger('ClientMetrics');
  private readonly hits = new Map<string, number[]>();
  private lastPrune = 0;

  constructor(private readonly usersService: UsersService) {}

  /** Resolves the calling device from its token, then records the report. */
  async reportForDeviceToken(
    userId: string,
    deviceToken: string,
    input: ClientMetricsInput,
  ): Promise<boolean> {
    const device = await this.usersService.findDeviceByUserToken(
      userId,
      deviceToken,
    );
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    return this.report(userId, device.id, input);
  }

  /** Returns false when the device is over its hourly budget. */
  report(
    userId: string,
    deviceId: string,
    input: ClientMetricsInput,
    now: number = Date.now(),
  ): boolean {
    if (!this.consume(deviceId, now)) {
      this.logger.debug(`Client metrics rate limited for device ${deviceId}`);
      return false;
    }

    this.logger.log(
      JSON.stringify({
        event: 'client-metrics',
        userId,
        deviceId,
        kind: input.kind,
        durationMs: input.durationMs ?? null,
        payloadBytes: input.payloadBytes ?? null,
        itemCount: input.itemCount ?? null,
        appVersion: input.appVersion ?? null,
        platform: input.platform ?? null,
        message: input.message?.slice(0, CLIENT_METRIC_MESSAGE_MAX) ?? null,
      }),
    );
    return true;
  }

  private consume(deviceId: string, now: number): boolean {
    const recent = (this.hits.get(deviceId) ?? []).filter(
      (t) => now - t < CLIENT_METRICS_WINDOW_MS,
    );
    if (recent.length >= CLIENT_METRICS_MAX_PER_HOUR) {
      this.hits.set(deviceId, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(deviceId, recent);
    this.maybePrune(now);
    return true;
  }

  /** Amortized: a full scan at most once per window, never per call. */
  private maybePrune(now: number): void {
    if (now - this.lastPrune < CLIENT_METRICS_WINDOW_MS) {
      return;
    }
    this.lastPrune = now;
    for (const [key, times] of this.hits) {
      if (times.every((t) => now - t >= CLIENT_METRICS_WINDOW_MS)) {
        this.hits.delete(key);
      }
    }
  }
}
