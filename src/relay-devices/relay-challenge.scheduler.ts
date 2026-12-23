import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RelayDevicesService } from './relay-devices.service';

/** Drops expired single-use challenges. Devices are `RelayDeviceRetentionScheduler`'s. */
@Injectable()
export class RelayChallengeScheduler {
  private readonly logger = new Logger(RelayChallengeScheduler.name);

  constructor(private readonly relay: RelayDevicesService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async cleanup(): Promise<void> {
    try {
      await this.relay.deleteExpiredChallenges();
    } catch (error) {
      this.logger.warn(
        `relay challenge cleanup failed: ${(error as Error).message}`,
      );
    }
  }
}
