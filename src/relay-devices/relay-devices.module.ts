import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { EventsModule } from '../events/events.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ServerManagerModule } from '../server-manager/server-manager.module';
import {
  APP_ATTEST_VERIFIER,
  NodeAppAttestVerifier,
} from './app-attest.verifier';
import { RelayAdminController } from './relay-admin.controller';
import { RelayAdminService } from './relay-admin.service';
import { RelayChallenge } from './relay-challenge.entity';
import { RelayChallengeScheduler } from './relay-challenge.scheduler';
import { RelayDevice } from './relay-device.entity';
import { RelayDeviceRetentionScheduler } from './relay-device-retention.scheduler';
import { RelayDevicesController } from './relay-devices.controller';
import { RelayDevicesService } from './relay-devices.service';
import { RelayFeatureGuard } from './relay-feature.guard';
import { RelayHub } from './relay-hub.entity';
import { RelayLiveActivitiesService } from './relay-live-activities.service';
import { RelayLiveActivity } from './relay-live-activity.entity';
import { RelayLimitsService } from './relay-limits.service';
import { RelayPushService } from './relay-push.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      RelayDevice,
      RelayChallenge,
      RelayHub,
      RelayLiveActivity,
    ]),
    AuthModule,
    EventsModule,
    NotificationsModule,
    ServerManagerModule,
  ],
  controllers: [RelayDevicesController, RelayAdminController],
  providers: [
    RelayDevicesService,
    RelayPushService,
    RelayLimitsService,
    RelayLiveActivitiesService,
    RelayAdminService,
    RelayFeatureGuard,
    RelayChallengeScheduler,
    RelayDeviceRetentionScheduler,
    { provide: APP_ATTEST_VERIFIER, useClass: NodeAppAttestVerifier },
  ],
})
export class RelayDevicesModule {}
