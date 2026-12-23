import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RelayDevicesService } from './relay-devices.service';

/**
 * Deletes devices revoked long ago, once a day. A failed run is logged and the
 * next run picks the same rows up again: the selection is by date, not by a
 * cursor, so nothing is lost by skipping a run.
 */
@Injectable()
export class RelayDeviceRetentionScheduler {
  private readonly logger = new Logger(RelayDeviceRetentionScheduler.name);

  constructor(private readonly relay: RelayDevicesService) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanup(): Promise<void> {
    try {
      const { deleted, undated } = await this.relay.purgeRevokedDevices();
      const kept =
        undated > 0 ? `; ${undated} revoked without a date were kept` : '';
      this.logger.log(
        `relay device cleanup: deleted ${deleted} device(s) revoked long ago${kept}`,
      );
    } catch (error) {
      this.logger.warn(
        `relay device cleanup failed, the next run retries: ${(error as Error).message}`,
      );
    }
  }
}
