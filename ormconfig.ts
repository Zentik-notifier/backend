import { DataSource } from 'typeorm';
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
} from './src/entities';
import { Changelog } from './src/entities/changelog.entity';
import { ServerSetting } from './src/entities/server-setting.entity';
import { RelayDevice } from './src/relay-devices/relay-device.entity';
import { RelayChallenge } from './src/relay-devices/relay-challenge.entity';
import { RelayHub } from './src/relay-devices/relay-hub.entity';
import { RelayLiveActivity } from './src/relay-devices/relay-live-activity.entity';
import { SystemAccessToken } from './src/system-access-token/system-access-token.entity';
import { AdminSubscription } from './src/entities/admin-subscription.entity';
import { InitialSchema1762016264000 } from './database/migrations/1762016264000-InitialSchema';
import { AddMagicCodeToUserBuckets1762032600961 } from './database/migrations/1762032600961-AddMagicCodeToUserBuckets';
import { AddIconAndRegistrationSettings1762036000000 } from './database/migrations/1762036000000-AddIconAndRegistrationSettings';
import { AddSocialLoginEnabledSetting1762037000000 } from './database/migrations/1762037000000-AddSocialLoginEnabledSetting';
import { AddIconUrlToBuckets1762423000000 } from './database/migrations/1762423000000-AddIconUrlToBuckets';
import { AddLogStorageDirectorySetting1762438000000 } from './database/migrations/1762438000000-AddLogStorageDirectorySetting';
import { AddPresetToBuckets1762500000000 } from './database/migrations/1762500000000-AddPresetToBuckets';
import { MakePasswordNullable1731839520000 } from './database/migrations/1731839520000-MakePasswordNullable';
import { AddNoPushDeliveryType1731847000000 } from './database/migrations/1731847000000-AddNoPushDeliveryType';
import { AddAdditionalInfoToEventsAndNotificationExecution1732021200000 } from './database/migrations/1732021200000-AddAdditionalInfoToEventsAndNotificationExecution';
import { AddCustomNameToUserBucket1732050933000 } from './database/migrations/1732050933000-AddCustomNameToUserBucket';
import { AddUniqueConstraintNotificationAck1732716000000 } from './database/migrations/1732716000000-AddUniqueConstraintNotificationAck';
import { AddUserLogsAndFeedbackEvent1763200000000 } from './database/migrations/1763200000000-AddUserLogsAndFeedbackEvent';
import { AddNotificationFailedEvent1763300000000 } from './database/migrations/1763300000000-AddNotificationFailedEvent';
import { CreateUserTemplatesTable1765194473000 } from './database/migrations/1765194473000-CreateUserTemplatesTable';
import { AddMetadataToUserDevices1766000000000 } from './database/migrations/1766000000000-AddMetadataToUserDevices';
import { CreateChangelogTable1767000000000 } from './database/migrations/1767000000000-CreateChangelogTable';
import { AddChangelogRemoteServerSetting1768000000000 } from './database/migrations/1768000000000-AddChangelogRemoteServerSetting';
import { AddActiveAndEntriesToChangelog1769000000000 } from './database/migrations/1769000000000-AddActiveAndEntriesToChangelog';
import { AddFailedCallsToSystemAccessToken1769100000000 } from './database/migrations/1769100000000-AddFailedCallsToSystemAccessToken';
import { AddBucketDeletionEvent1769200000000 } from './database/migrations/1769200000000-AddBucketDeletionEvent';
import { AddStoreLogsOnFsSetting1769300000000 } from './database/migrations/1769300000000-AddStoreLogsOnFsSetting';
import { AddDisableUserTrackingSetting1768638868000 } from './database/migrations/1768638868000-AddDisableUserTrackingSetting';
import { AddExternalNotifyEndpointsAndBucketLink1769400000000 } from './database/migrations/1769400000000-AddExternalNotifyEndpointsAndBucketLink';
import { AddEphemeralToMessages1769500000000 } from './database/migrations/1769500000000-AddEphemeralToMessages';
import { AddExternalSystemResponseToMessages1769600000000 } from './database/migrations/1769600000000-AddExternalSystemResponseToMessages';
import { AddScheduledSendAtToMessages1769700000000 } from './database/migrations/1769700000000-AddScheduledSendAtToMessages';
import { AddExternalNotifyCredentialsSetting1769800000000 } from './database/migrations/1769800000000-AddExternalNotifyCredentialsSetting';
import { AddExternalNotifySystemsEnabledSetting1769900000000 } from './database/migrations/1769900000000-AddExternalNotifySystemsEnabledSetting';
import { AddFileMediaTypeAndMimeToAttachments1770000000000 } from './database/migrations/1770000000000-AddFileMediaTypeAndMimeToAttachments';
import { ExtendDeviceTokenLength1770100000000 } from './database/migrations/1770100000000-ExtendDeviceTokenLength';
import { AddTagsToMessages1770200000000 } from './database/migrations/1770200000000-AddTagsToMessages';
import { AddPushAllowedAppIdsAndDeviceAppId1770300000000 } from './database/migrations/1770300000000-AddPushAllowedAppIdsAndDeviceAppId';
import { AddRelayDevices1770400000000 } from './database/migrations/1770400000000-AddRelayDevices';
import { AddNotificationsDeviceCursorIndex1770500000000 } from './database/migrations/1770500000000-AddNotificationsDeviceCursorIndex';
import { AddRelayDeviceVoipToken1770600000000 } from './database/migrations/1770600000000-AddRelayDeviceVoipToken';
import { AddRelayDeviceAdminFields1770700000000 } from './database/migrations/1770700000000-AddRelayDeviceAdminFields';
import { AddRelayDeviceWalkieTokens1770800000000 } from './database/migrations/1770800000000-AddRelayDeviceWalkieTokens';
import { AddRelayDeviceWidgetToken1770900000000 } from './database/migrations/1770900000000-AddRelayDeviceWidgetToken';
import { AddRelayLiveActivities1771000000000 } from './database/migrations/1771000000000-AddRelayLiveActivities';

config({ path: '.env' });

const dbType = (process.env.DB_TYPE as any) || 'postgres';

const dataSource = new DataSource({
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
      }),
  entities: [
    SystemAccessToken,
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
  migrations: [
    InitialSchema1762016264000,
    AddMagicCodeToUserBuckets1762032600961,
    AddIconAndRegistrationSettings1762036000000,
    AddSocialLoginEnabledSetting1762037000000,
    AddIconUrlToBuckets1762423000000,
    AddLogStorageDirectorySetting1762438000000,
    AddPresetToBuckets1762500000000,
    MakePasswordNullable1731839520000,
    AddNoPushDeliveryType1731847000000,
    AddAdditionalInfoToEventsAndNotificationExecution1732021200000,
    AddCustomNameToUserBucket1732050933000,
    AddUniqueConstraintNotificationAck1732716000000,
    AddUserLogsAndFeedbackEvent1763200000000,
    AddNotificationFailedEvent1763300000000,
    CreateUserTemplatesTable1765194473000,
    AddMetadataToUserDevices1766000000000,
    CreateChangelogTable1767000000000,
    AddChangelogRemoteServerSetting1768000000000,
    AddActiveAndEntriesToChangelog1769000000000,
    AddFailedCallsToSystemAccessToken1769100000000,
    AddBucketDeletionEvent1769200000000,
    AddStoreLogsOnFsSetting1769300000000,
    AddDisableUserTrackingSetting1768638868000,
    AddExternalNotifyEndpointsAndBucketLink1769400000000,
    AddEphemeralToMessages1769500000000,
    AddExternalSystemResponseToMessages1769600000000,
    AddScheduledSendAtToMessages1769700000000,
    AddExternalNotifyCredentialsSetting1769800000000,
    AddExternalNotifySystemsEnabledSetting1769900000000,
    AddFileMediaTypeAndMimeToAttachments1770000000000,
    ExtendDeviceTokenLength1770100000000,
    AddTagsToMessages1770200000000,
    AddPushAllowedAppIdsAndDeviceAppId1770300000000,
    AddRelayDevices1770400000000,
    AddNotificationsDeviceCursorIndex1770500000000,
    AddRelayDeviceVoipToken1770600000000,
    AddRelayDeviceAdminFields1770700000000,
    AddRelayDeviceWalkieTokens1770800000000,
    AddRelayDeviceWidgetToken1770900000000,
    AddRelayLiveActivities1771000000000,
  ],
  migrationsTableName: 'migrations',
});

export default dataSource;
