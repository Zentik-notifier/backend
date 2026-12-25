import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { config } from 'dotenv';
import {
  Attachment,
  Bucket,
  EntityExecution,
  EntityPermission,
  Event,
  ExternalNotifySystem,
  InviteCode,
  Message,
  Notification,
  NotificationPostpone,
  OAuthProvider,
  PayloadMapper,
  User,
  UserAccessToken,
  UserBucket,
  UserDevice,
  UserIdentity,
  UserSession,
  UserWebhook,
  UserSetting,
  MessageReminder,
  UserLog,
  UserTemplate,
  Changelog,
} from '../entities';
import { ServerSetting } from '../entities/server-setting.entity';
import { RelayDevice } from '../relay-devices/relay-device.entity';
import { RelayChallenge } from '../relay-devices/relay-challenge.entity';
import { RelayHub } from '../relay-devices/relay-hub.entity';
import { RelayLiveActivity } from '../relay-devices/relay-live-activity.entity';
import { SystemAccessToken } from '../system-access-token/system-access-token.entity';
import { SystemAccessTokenRequest } from '../system-access-token/system-access-token-request.entity';
import { AdminSubscription } from '../entities/admin-subscription.entity';

config({ path: '.env' });

const dbType = (process.env.DB_TYPE as any) || 'postgres';

export const databaseConfig: TypeOrmModuleOptions = {
  type: dbType,
  ...(dbType === 'sqlite'
    ? {
        database: process.env.DB_DATABASE || ':memory:',
      }
    : {
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432'),
        username: process.env.DB_USERNAME || 'zentik_user',
        password: process.env.DB_PASSWORD || 'zentik_password',
        database: process.env.DB_NAME || 'zentik',
        ssl:
          process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
        retryAttempts: 20,
        extra: {
          max: 20,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 2000,
        },
      }),
  entities: [
    SystemAccessToken,
    SystemAccessTokenRequest,
    PayloadMapper,
    Attachment,
    EntityExecution,
    Event,
    InviteCode,
    Message,
    User,
    UserBucket,
    UserAccessToken,
    UserDevice,
    UserSession,
    UserWebhook,
    UserIdentity,
    Bucket,
    EntityPermission,
    ExternalNotifySystem,
    RelayDevice,
    RelayChallenge,
    RelayHub,
    RelayLiveActivity,
    Notification,
    NotificationPostpone,
    OAuthProvider,
    UserSetting,
    ServerSetting,
    AdminSubscription,
    MessageReminder,
    UserLog,
    UserTemplate,
    Changelog,
  ],
  // NOTE: Migrations are run automatically during app bootstrap (see main.ts)
  // For manual migration management, use: npm run migration:run/revert/show
  // synchronize should be FALSE in production - use migrations instead
  // With synchronize on, TypeORM may drop indexes that are not in entity
  // metadata, such as the expression index IDX_notifications_device_created_id;
  // NotificationsPageIndexService recreates it at boot.
  synchronize: process.env.DB_SYNCHRONIZE === 'true',
  dropSchema: process.env.DB_DROP_SCHEMA === 'true',
  logging:
    process.env.DB_LOGGING === 'true' || process.env.LOG_LEVEL === 'debug',
};
