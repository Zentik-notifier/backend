import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RelayDevicesService } from './relay-devices.service';
import { RelayLiveActivitiesService } from './relay-live-activities.service';

/** Drops expired single-use challenges and Live Activity tokens. Devices are `RelayDeviceRetentionScheduler`'s. */
@Injectable()
export class RelayChallengeScheduler {
  private readonly logger = new Logger(RelayChallengeScheduler.name);

  constructor(
    private readonly relay: RelayDevicesService,
    private readonly activities: RelayLiveActivitiesService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async cleanup(): Promise<void> {
    try {
      await this.relay.deleteExpiredChallenges();
    } catch (error) {
      this.logger.warn(
        `relay challenge cleanup failed: ${(error as Error).message}`,
      );
    }
    try {
      await this.activities.deleteExpired();
    } catch (error) {
      this.logger.warn(
        `relay live activity cleanup failed: ${(error as Error).message}`,
      );
    }
  }
}
