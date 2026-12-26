import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { BucketsService } from '../buckets/buckets.service';
import { LocaleService } from '../common/services/locale.service';
import { UrlBuilderService } from '../common/services/url-builder.service';
import {
  ExecutionStatus,
  ExecutionType,
} from '../entities/entity-execution.entity';
import { Message } from '../entities/message.entity';
import { Notification } from '../entities/notification.entity';
import { ServerSettingType } from '../entities/server-setting.entity';
import { UserDevice } from '../entities/user-device.entity';
import { UserSettingType } from '../entities/user-setting.types';
import { EntityExecutionService } from '../entity-execution/entity-execution.service';
import { EntityPermissionService } from '../entity-permission/entity-permission.service';
import { EventTrackingService } from '../events/event-tracking.service';
import { GraphQLSubscriptionService } from '../graphql/services/graphql-subscription.service';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import { DevicePlatform } from '../users/dto';
import { UsersService } from '../users/users.service';
import { FirebasePushService } from './firebase-push.service';
import { IOSPushService, SendResult } from './ios-push.service';
import { AutoActionSettings } from './notification-actions.util';
import { NotificationDeliveryType, PushMode } from './notifications.types';
import { WebPushService } from './web-push.service';
import { IosDeliveryStrategy } from './dto/external-notify.dto';

export interface PushResult {
  success: boolean;
  successCount?: number;
  errorCount?: number;
  errors?: string[];
  error?: string;
}

interface BuiltExternalPayload {
  platform: DevicePlatform;
  privatizedPayload: any;
  payload: any;
  deviceData: any;
  // Kept for request shaping towards notify-external; no longer
  // duplicated in execution output now that the external API
  // returns full iOS metadata in `providerResponse.data`.
  retryWithoutEncEnabled?: boolean;
}
@Injectable()
export class PushNotificationOrchestratorService {
  private readonly logger = new Logger(
    PushNotificationOrchestratorService.name,
  );

  constructor(
    @InjectRepository(Notification)
    private readonly notificationsRepository: Repository<Notification>,
    @InjectRepository(UserDevice)
    private readonly userDevicesRepository: Repository<UserDevice>,
    private readonly iosPushService: IOSPushService,
    private readonly firebasePushService: FirebasePushService,
    private readonly entityPermissionService: EntityPermissionService,
    private readonly subscriptionService: GraphQLSubscriptionService,
    private readonly webPushService: WebPushService,
    private readonly urlBuilderService: UrlBuilderService,
    private readonly bucketsService: BucketsService,
    private readonly eventTrackingService: EventTrackingService,
    private readonly entityExecutionService: EntityExecutionService,
    private readonly usersService: UsersService,
    private readonly serverSettingsService: ServerSettingsService,
    private readonly localeService: LocaleService,
  ) {}

  private parseListSetting(raw?: string | null): number[] | undefined {
    if (!raw) return undefined;
    try {
      // Accept comma-separated or JSON array
      const arr = raw.trim().startsWith('[') ? JSON.parse(raw) : raw.split(',');
      return (arr as any[]).map((v) => Number(v)).filter((n) => !isNaN(n));
    } catch {
      return undefined;
    }
  }

  private buildAutoActionSettings(
    settings: Map<UserSettingType, any>,
  ): AutoActionSettings {
    const defaultSnoozesRaw = settings.get(
      UserSettingType.DefaultSnoozes,
    )?.valueText;
    const defaultPostponesRaw = settings.get(
      UserSettingType.DefaultPostpones,
    )?.valueText;

    const defaultSnoozes = this.parseListSetting(defaultSnoozesRaw);
    const defaultPostpones = this.parseListSetting(defaultPostponesRaw);

    const unencryptOnBigPayload =
      settings.get(UserSettingType.UnencryptOnBigPayload)?.valueBool ?? false;

    return {
      autoAddDeleteAction:
        settings.get(UserSettingType.AutoAddDeleteAction)?.valueBool ?? true,
      autoAddMarkAsReadAction:
        settings.get(UserSettingType.AutoAddMarkAsReadAction)?.valueBool ??
        true,
      autoAddOpenNotificationAction:
        settings.get(UserSettingType.AutoAddOpenNotificationAction)
          ?.valueBool ?? false,
      unencryptOnBigPayload,
      defaultSnoozes,
      defaultPostpones,
    };
  }

  /**
   * Build metadata object for NOTIFICATION / NOTIFICATION_FAILED events.
   * For iOS passthrough, we propagate platform plus sentWith/availableMethods
   * coming from notify-external; for other platforms we currently track only
   * the platform.
   */
  private buildNotificationTrackingMetadata(
    platform: DevicePlatform,
    data?: any,
  ): Record<string, any> | undefined {
    if (!platform && !data) {
      return undefined;
    }

    const meta: Record<string, any> = {};

    if (platform) {
      meta.platform = platform;
    }

    if (platform === DevicePlatform.IOS && data) {
      const { sentWith, availableMethods } = data as {
        sentWith?: IosDeliveryStrategy;
        availableMethods?: IosDeliveryStrategy[];
      };

      if (sentWith) {
        meta.sentWith = sentWith;
      }
      if (Array.isArray(availableMethods) && availableMethods.length > 0) {
        meta.availableMethods = availableMethods;
      }
    }

    return Object.keys(meta).length > 0 ? meta : undefined;
  }

  // iOS delivery metadata is now provided directly by the external
  // notify-external API in `providerResponse.data`, so we no longer
  // derive or store additional iosMeta fields here.

  private async getDeviceSettingsForMultipleDevices(
    devices: Array<{ deviceId: string; userId: string }>,
  ): Promise<Map<string, AutoActionSettings>> {
    const settingsMap = new Map<string, AutoActionSettings>();

    // Get all settings for all devices in parallel
    const configTypes = [
      UserSettingType.AutoAddDeleteAction,
      UserSettingType.AutoAddMarkAsReadAction,
      UserSettingType.AutoAddOpenNotificationAction,
      UserSettingType.DefaultSnoozes,
      UserSettingType.DefaultPostpones,
      UserSettingType.UnencryptOnBigPayload,
    ];

    // Fetch settings once per device in parallel
    const settingsPromises = devices.map(async ({ deviceId, userId }) => {
      const settings = await this.usersService.getMultipleUserSettings(
        userId,
        configTypes,
        deviceId, // Pass deviceId for device-specific settings
      );

      const deviceSettings: AutoActionSettings =
        this.buildAutoActionSettings(settings);

      return { deviceId, deviceSettings };
    });

    const results = await Promise.all(settingsPromises);

    // Build map: deviceId -> settings
    results.forEach(({ deviceId, deviceSettings }) => {
      settingsMap.set(deviceId, deviceSettings);
    });

    return settingsMap;
  }

  /**
   * Send push notifications to devices for given notifications
   * Handles passthrough, snooze checks, onlyLocal devices, and error handling
   * Reusable method for both create() and resendNotification()
   * Completely autonomous - loads devices, settings, buckets internally
   */
  public async sendPushToDevices(
    notifications: Notification[],
    userIds: string[],
    bucketId?: string,
    skipNotificationTracking = false,
  ): Promise<{
    processedNotifications: Notification[];
    successCount: number;
    errorCount: number;
    snoozedCount: number;
    errors: string[];
    iosSent: number;
    androidSent: number;
    webSent: number;
  }> {
    // Get target devices for all users (including onlyLocal devices)
    const targetDevices = await this.userDevicesRepository.find({
      where: {
        userId: In(userIds),
      },
      relations: ['user'],
      order: { lastUsed: 'DESC' },
    });

    // Get device-specific settings in batch (1 query per device)
    const deviceInfoArray = targetDevices.map((d) => ({
      deviceId: d.id,
      userId: d.userId,
    }));
    const deviceSettingsMap =
      await this.getDeviceSettingsForMultipleDevices(deviceInfoArray);

    // Tracking moved after processedNotifications is defined

    // Get user-bucket relationships for snooze checking if bucketId is provided
    let userBucketMap: Map<string, any> | undefined;
    if (bucketId && userIds.length > 0) {
      const userBuckets =
        await this.bucketsService.findUserBucketsByBucketAndUsers(
          bucketId,
          userIds,
        );
      userBucketMap = new Map(userBuckets.map((ub) => [ub.userId, ub]));
    }

    // Process notifications to add attachment URLs
    const processedNotifications =
      this.urlBuilderService.processNotifications(notifications);

    const deviceIdToDevice: Record<string, UserDevice> = Object.fromEntries(
      targetDevices.map((d) => [d.id, d]),
    );

    let successCount = 0;
    let errorCount = 0;
    let snoozedCount = 0;
    const errors: string[] = [];
    let iosSent = 0;
    let androidSent = 0;
    let webSent = 0;

    for (const notif of processedNotifications) {
      const device = notif.userDeviceId
        ? deviceIdToDevice[notif.userDeviceId]
        : undefined;
      if (!device) {
        this.logger.warn(
          `No device found for notification ${notif.id} (user ${notif.userId})`,
        );
        continue;
      }

      // If device is local-only, skip external push
      if (device.onlyLocal) {
        continue;
      }

      // If message deliveryType is NO_PUSH, skip external push (notification already saved to DB)
      if (notif.message?.deliveryType === NotificationDeliveryType.NO_PUSH) {
        continue;
      }

      // Check if bucket is snoozed for this user before sending push
      if (bucketId && userBucketMap) {
        const isSnoozed = this.isBucketSnoozedForUserFromData(
          bucketId,
          device.userId,
          userBucketMap.get(device.userId),
        );

        if (isSnoozed) {
          snoozedCount++;
          continue;
        }
      }

      // Get device-specific settings
      const deviceSettings = deviceSettingsMap.get(device.id)!;

      const result = await this.dispatchPush(
        notif,
        device,
        deviceSettings,
        skipNotificationTracking,
      );
      try {
        if (result.success) {
          successCount++;
          if (device.platform === DevicePlatform.IOS) iosSent++;
          else if (device.platform === DevicePlatform.ANDROID) androidSent++;
          else if (device.platform === DevicePlatform.WEB) webSent++;
          await this.notificationsRepository.update(notif.id, {
            sentAt: new Date(),
          });
        } else if (result.error) {
          errorCount++;
          errors.push(`Device ${device.id}: ${result.error}`);
          await this.notificationsRepository.update(notif.id, {
            error: result.error,
          });
        }
      } catch (updateError) {
        this.logger.error(
          `Failed to update notification ${notif.id} after send attempt`,
          updateError,
        );
      }
    }

    return {
      processedNotifications,
      successCount,
      errorCount,
      snoozedCount,
      errors,
      androidSent,
      iosSent,
      webSent,
    };
  }

  /**
   * Check if a bucket is snoozed for a specific user using pre-loaded data
   * @param bucketId - The bucket ID to check
   * @param userId - The user ID to check snooze status for
   * @param userBucket - The pre-loaded user-bucket data (can be undefined if no relationship exists)
   * @returns true if the bucket is currently snoozed, false otherwise
   */
  private isBucketSnoozedForUserFromData(
    bucketId: string,
    userId: string,
    userBucket?: any,
  ): boolean {
    try {
      // If no user-bucket relationship exists, user should receive notifications (no snooze configured)
      if (!userBucket) {
        return false;
      }

      // Check if bucket is snoozed until a specific time
      if (userBucket.snoozeUntil) {
        const now = new Date();
        const snoozeUntil = new Date(userBucket.snoozeUntil);

        if (now < snoozeUntil) {
          this.logger.debug(
            `Bucket ${bucketId} is snoozed until ${snoozeUntil.toISOString()} for user ${userId}`,
          );
          return true;
        }
      }

      // Check recurring snooze schedules
      if (userBucket.snoozes && userBucket.snoozes.length > 0) {
        const now = new Date();
        const currentDay = now
          .toLocaleDateString('en-US', { weekday: 'long' })
          .toLowerCase();
        const currentTime = now.toTimeString().slice(0, 5); // HH:MM format

        for (const schedule of userBucket.snoozes) {
          if (!schedule.isEnabled) continue;

          if (schedule.days.includes(currentDay)) {
            if (
              currentTime >= schedule.timeFrom &&
              currentTime <= schedule.timeTill
            ) {
              this.logger.debug(
                `Bucket ${bucketId} is snoozed due to recurring schedule for user ${userId} (${currentDay} ${schedule.timeFrom}-${schedule.timeTill})`,
              );
              return true;
            }
          }
        }
      }

      return false;
    } catch (error) {
      this.logger.error(
        `Error checking snooze status for bucket ${bucketId} and user ${userId}:`,
        error,
      );
      // If there's an error checking snooze status, allow the notification to be sent
      return false;
    }
  }

  /**
   * Create notifications for all authorized users for a message (DB + subscriptions),
   * without waiting for push delivery. Returns the notifications and the user IDs.
   */
  public async createNotificationsForMessage(
    message: Message,
    requesterId: string,
    userIds?: string[],
    addReminderPrefix = false,
  ): Promise<{ notifications: Notification[]; authorizedUsers: string[] }> {
    // Get authorized users for the bucket (includes public bucket logic and requester when applicable)
    let authorizedUsers =
      await this.entityPermissionService.getBucketAuthorizedUserIds(
        message.bucketId,
        requesterId,
      );

    // Filter by specific userIds if provided
    if (userIds && userIds.length > 0) {
      authorizedUsers = authorizedUsers.filter((userId) =>
        userIds.includes(userId),
      );
    }

    if (authorizedUsers.length === 0) {
      this.logger.warn(
        `No authorized users found for bucket ${message.bucketId}${userIds ? ` with userIds filter: ${userIds.join(', ')}` : ''}`,
      );
      return { notifications: [], authorizedUsers: [] };
    }

    // Get target devices to create notifications
    const targetDevices = await this.userDevicesRepository.find({
      where: {
        userId: In(authorizedUsers),
      },
      relations: ['user'],
      order: { lastUsed: 'DESC' },
    });

    // Create one notification per device (user + device pair)
    const notificationsPerDevice: Notification[] = [];
    for (const device of targetDevices) {
      const notification = this.notificationsRepository.create({
        userId: device.userId,
        userDeviceId: device.id,
        message: message,
      } as any);

      const savedResult = await this.notificationsRepository.save(notification);
      const saved: Notification = Array.isArray(savedResult)
        ? savedResult[0]
        : (savedResult as Notification);
      notificationsPerDevice.push(saved);
    }

    // Load relations and publish GraphQL subscriptions
    const notificationsWithRelations: Notification[] = [];
    for (const notification of notificationsPerDevice) {
      const notificationWithRelations =
        await this.notificationsRepository.findOne({
          where: { id: notification.id },
          relations: ['user', 'message', 'message.bucket', 'userDevice'],
        });
      if (notificationWithRelations) {
        notificationsWithRelations.push(notificationWithRelations);
        try {
          await this.subscriptionService.publishNotificationCreated(
            notificationWithRelations,
            notificationWithRelations.userId,
          );
          if (notificationWithRelations.message) {
            await this.subscriptionService.publishMessageCreated(
              notificationWithRelations.message,
              notificationWithRelations.userId,
            );
          }
        } catch (error) {
          this.logger.error(
            `Failed to publish notification subscription for user ${notificationWithRelations.userId}`,
            error,
          );
        }
      }
    }

    // Optionally add reminder prefix
    const finalNotifications = addReminderPrefix
      ? notificationsWithRelations.map((n) => this.addReminderPrefix(n))
      : notificationsWithRelations;

    return { notifications: finalNotifications, authorizedUsers };
  }

  /**
   * Create notifications and send push notifications (legacy API, kept for callers
   * that still want to await full delivery).
   */
  async create(
    message: Message,
    requesterId: string,
    userIds?: string[],
    skipNotificationTracking = false,
    addReminderPrefix = false,
  ): Promise<Notification[]> {
    const { notifications, authorizedUsers } =
      await this.createNotificationsForMessage(
        message,
        requesterId,
        userIds,
        addReminderPrefix,
      );

    if (notifications.length === 0 || authorizedUsers.length === 0) {
      return [];
    }

    const {
      processedNotifications,
      successCount,
      errorCount,
      snoozedCount,
      iosSent,
      androidSent,
      webSent,
    } = await this.sendPushToDevices(
      notifications,
      authorizedUsers,
      message.bucketId,
      skipNotificationTracking,
    );

    // Log summary
    this.logger.log(
      `Message ${message.id} → Users [${authorizedUsers.join(',')}] → ${successCount} sent, ${errorCount} failed, ${snoozedCount} snoozed | iOS ${iosSent}, Android ${androidSent}, Web ${webSent}`,
    );

    return processedNotifications;
  }

  private async invalidateDeviceAfterPushFailure(
    userDevice: UserDevice,
    reason: string,
    skipTracking: boolean,
  ): Promise<void> {
    try {
      const { affected } = await this.userDevicesRepository.delete({
        id: userDevice.id,
      });
      if (!affected) {
        return;
      }

      this.logger.warn(
        `Removed device ${userDevice.id} (user ${userDevice.userId}, platform ${userDevice.platform}) after push failure: ${reason}`,
      );

      if (!skipTracking) {
        await this.eventTrackingService.trackDeviceUnregister(
          userDevice.userId,
          userDevice.id,
        );
      }
    } catch (error: any) {
      this.logger.error(
        `Failed to remove invalid device ${userDevice.id}: ${error?.message}`,
      );
    }
  }

  /**
   * Extracted push sending logic for a single notification-device pair.
   */
  public async sendPushToSingleDeviceStateless(
    notification: Notification,
    userDevice: UserDevice,
    settings: AutoActionSettings,
    skipTracking = false,
  ): Promise<{ success: boolean; error?: string }> {
    const startTime = Date.now();
    let executionStatus: ExecutionStatus = ExecutionStatus.SUCCESS;
    let executionError: string | undefined;
    let executionOutput: string | undefined;
    let privatizedInput: string = JSON.stringify({
      platform: userDevice.platform,
      notificationId: notification.id,
    });

    try {
      const allowUnencryptedRetryOnPayloadTooLarge =
        settings.unencryptOnBigPayload ?? false;

      let result: { success: boolean; error?: string } = { success: false };
      let providerResponse: any;

      if (userDevice.platform === DevicePlatform.IOS) {
        const { privatizedPayload, ...iosResult } =
          await this.iosPushService.send(notification, [userDevice], settings, {
            allowUnencryptedRetryOnPayloadTooLarge,
          });

        result = { success: !!iosResult.success, error: iosResult.error };

        if (privatizedPayload) {
          privatizedInput = JSON.stringify(privatizedPayload);
        }

        const firstResult = iosResult.results?.[0];

        if (firstResult && firstResult.payloadTooLarge) {
          const retrySucceeded = !!firstResult?.retrySuccess;
          const retryAttempted =
            !!firstResult?.retriedWithoutEncryption || retrySucceeded;
          const retryInfo = retryAttempted
            ? ` (retry ${retrySucceeded ? 'succeeded' : 'failed'})`
            : ' (retry not attempted)';
          executionError = `iOS PayloadTooLarge detected${retryInfo}`;
          executionStatus = retrySucceeded
            ? ExecutionStatus.SUCCESS
            : ExecutionStatus.ERROR;
        }

        // Build a trimmed providerResponse for EntityExecution output
        providerResponse = iosResult;
      } else if (userDevice.platform === DevicePlatform.ANDROID) {
        const { privatizedPayload, ...androidResult } =
          await this.firebasePushService.send(
            notification,
            [userDevice],
            settings,
          );
        providerResponse = androidResult;
        const ok =
          androidResult.success && (androidResult.successCount || 0) > 0;
        const firstError = androidResult.results?.find(
          (r) => !r.success,
        )?.error;
        result = { success: ok, error: ok ? undefined : firstError };

        if (privatizedPayload) {
          privatizedInput = JSON.stringify(privatizedPayload);
        }
      } else if (userDevice.platform === DevicePlatform.WEB) {
        const { privatizedPayload, ...webResult } =
          await this.webPushService.send(notification, [userDevice], settings);
        providerResponse = webResult;
        const ok = !!webResult.success;
        const firstError = webResult.results?.find((r) => !r.success)?.error;
        result = { success: ok, error: ok ? undefined : firstError };

        if (privatizedPayload) {
          privatizedInput = JSON.stringify(privatizedPayload);
        }
      } else {
        this.logger.warn(
          `Unsupported platform for device ${userDevice.id}: ${String(userDevice.platform)}`,
        );
        result = { success: false, error: 'Unsupported platform' };
        executionStatus = ExecutionStatus.SKIPPED;
        executionError = 'Unsupported platform';
        privatizedInput = JSON.stringify({
          platform: userDevice.platform,
          notificationId: notification.id,
          error: 'Unsupported platform',
        });
      }

      const baseOutput: any = {
        deviceId: userDevice.id,
        platform: userDevice.platform,
        sentAt: new Date().toISOString(),
        providerResponse,
      };

      if (!result.success && result.error) {
        executionStatus = ExecutionStatus.ERROR;
        executionError = result.error;
      }

      executionOutput = JSON.stringify(baseOutput);

      // Track execution in entity_executions
      const durationMs = Date.now() - startTime;
      await this.entityExecutionService.create({
        type: ExecutionType.NOTIFICATION,
        status: executionStatus,
        entityName: userDevice.platform,
        entityId: notification.id,
        userId: userDevice.userId,
        input: privatizedInput,
        output: executionOutput,
        errors: executionError,
        durationMs,
      });

      // Track event with platform info
      if (!skipTracking) {
        const metadata = { platform: userDevice.platform };

        await this.eventTrackingService.trackNotification(
          userDevice.userId,
          userDevice.id,
          notification.id,
          metadata,
        );

        if (!result.success) {
          await this.eventTrackingService.trackNotificationFailed(
            userDevice.userId,
            userDevice.id,
            notification.id,
            metadata,
          );
        }
      }

      if (!result.success && userDevice.platform === DevicePlatform.IOS) {
        const iosProvider = providerResponse as SendResult | undefined;
        const firstFailed = iosProvider?.results?.[0]?.result?.failed?.[0];
        const status = Number(firstFailed?.status);
        const reason: string | undefined = firstFailed?.response?.reason;
        const isInvalidToken =
          status === 410 ||
          (status === 400 &&
            (reason === 'BadDeviceToken' || reason === 'ExpiredToken'));
        if (isInvalidToken) {
          await this.invalidateDeviceAfterPushFailure(
            userDevice,
            `APNs ${status} ${reason ?? 'Unregistered'}`,
            skipTracking,
          );
        }
      }

      return result;
    } catch (error: any) {
      const durationMs = Date.now() - startTime;
      executionStatus = ExecutionStatus.ERROR;
      executionError = error.message;

      this.logger.error(
        `Failed to send push (stateless) for notification ${notification.id} (device ${userDevice.id})`,
        error,
      );

      await this.entityExecutionService.create({
        type: ExecutionType.NOTIFICATION,
        status: executionStatus,
        entityName: userDevice.platform,
        entityId: notification.id,
        userId: userDevice.userId,
        input: privatizedInput,
        output: undefined,
        errors: executionError,
        durationMs,
      });

      if (!skipTracking) {
        await this.eventTrackingService.trackNotificationFailed(
          userDevice.userId,
          userDevice.id,
          notification.id,
          { platform: userDevice.platform },
        );
      }

      return { success: false, error: error.message };
    }
  }

  /**
   * Get push mode (Off/Local/Onboard/Passthrough) for a specific platform
   */
  private async getPushMode(platform: DevicePlatform): Promise<PushMode> {
    let settingType: ServerSettingType;

    switch (platform) {
      case DevicePlatform.IOS:
        settingType = ServerSettingType.ApnPush;
        break;
      case DevicePlatform.ANDROID:
        settingType = ServerSettingType.FirebasePush;
        break;
      case DevicePlatform.WEB:
        settingType = ServerSettingType.WebPush;
        break;
      default:
        return PushMode.OFF;
    }

    const mode = await this.serverSettingsService.getStringValue(
      settingType,
      PushMode.OFF,
    );

    // Validate the mode value
    if (
      mode === PushMode.OFF ||
      mode === PushMode.LOCAL ||
      mode === PushMode.ONBOARD ||
      mode === PushMode.PASSTHROUGH
    ) {
      return mode as PushMode;
    }

    this.logger.warn(
      `Invalid push mode '${mode}' for ${platform}, defaulting to 'Off'`,
    );
    return PushMode.OFF;
  }

  /**
   * Decide whether to send via onboard services, passthrough, or not at all, based on server settings.
   */
  private async dispatchPush(
    notification: Notification,
    userDevice: UserDevice,
    userSettings: AutoActionSettings,
    skipTracking = false,
  ): Promise<{ success: boolean; error?: string }> {
    // Get the push mode for this platform
    const mode = await this.getPushMode(userDevice.platform);

    // Off - don't send anything (no push, no local)
    if (mode === PushMode.OFF) {
      return {
        success: false,
        error: 'Notifications completely disabled for this platform',
      };
    }

    // Local - device-only notifications (no server push)
    if (mode === PushMode.LOCAL) {
      return {
        success: false,
        error: 'Local mode: notifications handled by device only',
      };
    }

    // Onboard - use local onboard push services (APN, Firebase, WebPush)
    if (mode === PushMode.ONBOARD) {
      return this.sendPushToSingleDeviceStateless(
        notification,
        userDevice,
        userSettings,
        skipTracking,
      );
    }

    // Passthrough - use passthrough server
    if (mode === PushMode.PASSTHROUGH) {
      const server = await this.serverSettingsService.getStringValue(
        ServerSettingType.PushNotificationsPassthroughServer,
      );
      const token = await this.serverSettingsService.getStringValue(
        ServerSettingType.PushPassthroughToken,
      );

      if (!server || !token) {
        const error =
          'Passthrough mode enabled but server or token not configured';
        this.logger.error(error);
        return { success: false, error };
      }

      return this.sendViaPassthrough(
        server,
        token,
        notification,
        userDevice,
        skipTracking,
      );
    }

    // Should never reach here due to validation in getPushMode
    return { success: false, error: 'Invalid push mode' };
  }

  /**
   * Send push by delegating to an external server notify endpoint.
   */
  private async sendViaPassthrough(
    server: string,
    token: string,
    notification: Notification,
    userDevice: UserDevice,
    skipTracking = false,
  ): Promise<{ success: boolean; error?: string }> {
    const startTime = Date.now();
    let executionStatus: ExecutionStatus = ExecutionStatus.SUCCESS;
    let executionError: string | undefined;
    let executionOutput: string | undefined;

    try {
      const url = `${server.replace(/\/$/, '')}/notifications/notify-external`;

      const payload = await this.buildExternalPayload(notification, userDevice);
      if (!payload) {
        return { success: false, error: 'Failed to build external payload' };
      }
      const { privatizedPayload, ...rest } = payload;
      this.logger.log(
        `Passthrough send | notifId=${notification.id} platform=${payload.platform} url=${url} hasToken=${!!token}`,
      );

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(rest),
      });

      const contentType = res.headers.get('content-type') || '';

      // Extract all X-Token-* headers BEFORE parsing body (extensible)
      let tokenId: string | null = null;
      const tokenHeaders: Record<string, string> = {};
      try {
        res.headers.forEach((value, key) => {
          const lowerKey = key.toLowerCase();
          if (lowerKey.startsWith('x-token-')) {
            tokenHeaders[lowerKey] = value;
            if (lowerKey === 'x-token-id') {
              tokenId = value;
            }
          }
        });
      } catch {}

      const calls = tokenHeaders['x-token-calls'] ?? null;
      const maxCalls = tokenHeaders['x-token-maxcalls'] ?? null;
      const totalCalls = tokenHeaders['x-token-totalcalls'] ?? null;
      const remaining = tokenHeaders['x-token-remaining'] ?? null;

      // Parse body only if JSON
      let data: any = {};
      if (contentType.includes('application/json')) {
        data = await res.json().catch(() => ({}));
      } else {
        const canReadText = typeof (res as any).text === 'function';
        if (canReadText) {
          await (res as any).text().catch(() => '');
        }
      }

      if (res.ok) {
        this.logger.log(
          `Passthrough done | notifId=${notification.id} status=ok tokenId=${tokenId || 'n/a'} calls=${calls || 'n/a'}/${maxCalls || 'n/a'} total=${totalCalls || 'n/a'} remaining=${remaining ?? 'n/a'}`,
        );

        const providerResponse: any = {
          ...res,
          data,
        };

        const baseOutput: any = {
          deviceId: userDevice.id,
          platform: userDevice.platform,
          sentAt: new Date().toISOString(),
          providerResponse,
        };

        executionOutput = JSON.stringify(baseOutput);

        // Read token usage headers and update ServerSettings stats
        try {
          if (tokenId) {
            const setting = await this.serverSettingsService.getSettingByType(
              ServerSettingType.SystemTokenUsageStats,
            );

            let usageMap: Record<string, any> = {};
            if (setting?.valueText) {
              try {
                usageMap = JSON.parse(setting.valueText);
              } catch {
                usageMap = {};
              }
            }

            const prev = usageMap[tokenId] || {};
            const nowIso = new Date().toISOString();
            const newStats: Record<string, any> = { lastCall: nowIso };
            if (token) newStats.token = token;

            // Deriva dinamicamente i campi da tutti gli header X-Token-*
            Object.entries(tokenHeaders).forEach(([headerKey, headerValue]) => {
              const suffix = headerKey.replace(/^x-token-/, '');
              if (!suffix || suffix === 'id') return;

              // Converte "failedcalls" -> "failedCalls", "totalfailedcalls" -> "totalFailedCalls", ecc.
              const camelKey = suffix
                .split('-')
                .map((part, index) =>
                  index === 0
                    ? part.toLowerCase()
                    : part.charAt(0).toUpperCase() +
                      part.slice(1).toLowerCase(),
                )
                .join('');

              if (!camelKey) return;

              const numericValue = Number(headerValue);
              const valueToStore = Number.isFinite(numericValue)
                ? numericValue
                : headerValue;

              newStats[camelKey] = valueToStore;
            });

            // Store all X-Token-* headers in a nested map per raw values
            if (Object.keys(tokenHeaders).length > 0) {
              newStats.headers = {
                ...(prev.headers || {}),
                ...tokenHeaders,
              };
            }

            usageMap[tokenId] = { ...prev, ...newStats };

            await this.serverSettingsService.updateSetting(
              ServerSettingType.SystemTokenUsageStats,
              { valueText: JSON.stringify(usageMap) },
            );
          }
        } catch (e) {
          this.logger.debug(
            `Failed to update SystemTokenUsageStats from passthrough headers: ${e}`,
          );
        }

        // Track successful passthrough execution
        // Payload is already privatized by buildExternalPayload
        const privatizedPassthroughInput = JSON.stringify(privatizedPayload);
        const durationMs = Date.now() - startTime;
        await this.entityExecutionService.create({
          type: ExecutionType.NOTIFICATION,
          status: executionStatus,
          entityName: userDevice.platform,
          entityId: notification.id,
          userId: userDevice.userId,
          input: privatizedPassthroughInput,
          output: executionOutput,
          errors: undefined,
          durationMs,
        });

        if (!skipTracking) {
          const meta = this.buildNotificationTrackingMetadata(
            userDevice.platform,
            data,
          );
          await this.eventTrackingService.trackNotification(
            userDevice.userId,
            userDevice.id,
            notification.id,
            meta,
          );
        }

        return { success: true };
      }

      const error =
        (data && (data.error || data.message)) || `HTTP ${res.status}`;
      this.logger.warn(
        `Passthrough done | notifId=${notification.id} status=${res.status} error=${error}`,
      );

      // Track failed passthrough execution
      executionStatus = ExecutionStatus.ERROR;
      executionError = error;
      const durationMs = Date.now() - startTime;

      // Include response details in output even for errors
      const providerResponse: any = {
        ...res,
        data,
      };

      const errorBaseOutput: any = {
        deviceId: userDevice.id,
        platform: userDevice.platform,
        sentAt: new Date().toISOString(),
        providerResponse,
      };

      const errorOutput = JSON.stringify(errorBaseOutput);

      // Payload is already privatized by buildExternalPayload
      const privatizedPassthroughInput = JSON.stringify(privatizedPayload);
      await this.entityExecutionService.create({
        type: ExecutionType.NOTIFICATION,
        status: executionStatus,
        entityName: userDevice.platform,
        entityId: notification.id,
        userId: userDevice.userId,
        input: privatizedPassthroughInput,
        output: errorOutput,
        errors: executionError,
        durationMs,
      });

      if (!skipTracking) {
        const meta = this.buildNotificationTrackingMetadata(
          userDevice.platform,
          data,
        );
        await this.eventTrackingService.trackNotificationFailed(
          userDevice.userId,
          userDevice.id,
          notification.id,
          meta,
        );
      }

      return { success: false, error };
    } catch (error: any) {
      this.logger.error(
        `Passthrough done | notifId=${notification.id} status=exception error=${error?.message || 'unknown'}`,
      );

      // Track exception in passthrough execution
      const durationMs = Date.now() - startTime;
      executionStatus = ExecutionStatus.ERROR;
      executionError = error?.message || 'Passthrough error';

      // If payload was not built, create fallback input
      const fallbackInput = JSON.stringify({
        platform: userDevice.platform,
        notificationId: notification.id,
        error: executionError,
      });

      // Try to get payload if buildExternalPayload was called before error
      let privatizedPassthroughInput = fallbackInput;
      try {
        const payload = await this.buildExternalPayload(
          notification,
          userDevice,
        );
        privatizedPassthroughInput = JSON.stringify(payload);
      } catch {
        // If buildExternalPayload also fails, use fallback
      }

      await this.entityExecutionService.create({
        type: ExecutionType.NOTIFICATION,
        status: executionStatus,
        entityName: userDevice.platform,
        entityId: notification.id,
        userId: userDevice.userId,
        input: privatizedPassthroughInput,
        output: undefined,
        errors: executionError,
        durationMs,
      });

      if (!skipTracking) {
        await this.eventTrackingService.trackNotificationFailed(
          userDevice.userId,
          userDevice.id,
          notification.id,
          { platform: userDevice.platform },
        );
      }

      return { success: false, error: error?.message || 'Passthrough error' };
    }
  }

  private async buildExternalPayload(
    notification: Notification,
    device: UserDevice,
  ) {
    // Get user settings for automatic actions
    const configTypes = [
      UserSettingType.AutoAddDeleteAction,
      UserSettingType.AutoAddMarkAsReadAction,
      UserSettingType.AutoAddOpenNotificationAction,
      UserSettingType.DefaultSnoozes,
      UserSettingType.DefaultPostpones,
      UserSettingType.UnencryptOnBigPayload,
    ];

    const settings = await this.usersService.getMultipleUserSettings(
      device.userId,
      configTypes,
      device.id,
    );

    const userSettings = this.buildAutoActionSettings(settings);

    let returnValue: BuiltExternalPayload | null = null;

    if (device.platform === DevicePlatform.IOS) {
      // 1) Encrypted variant (per-device, uses public key when available)
      const {
        payload: encryptedPayload,
        priority: encryptedPriority,
        topic: encryptedTopic,
        privatizedPayload: encryptedPrivatized,
      } = await this.iosPushService.buildAPNsPayload(
        notification,
        userSettings,
        device,
      );

      // 2) Unencrypted variant (only when user/device setting allows retry)
      let unencryptedVariant:
        | {
            payload: any;
            priority: number;
            topic: string | undefined;
            privatizedPayload: any;
          }
        | undefined;

      const unencryptSetting = settings.get(
        UserSettingType.UnencryptOnBigPayload,
      );
      const allowUnencryptedRetryOnPayloadTooLarge =
        !!unencryptSetting?.valueBool;
      if (allowUnencryptedRetryOnPayloadTooLarge) {
        const {
          payload: unencPayload,
          priority: unencPriority,
          topic: unencTopic,
          privatizedPayload: unencPriv,
        } = await this.iosPushService.buildAPNsPayload(
          notification,
          userSettings,
          undefined, // no device -> no encryption
        );
        unencryptedVariant = {
          payload: unencPayload,
          priority: unencPriority,
          topic: unencTopic,
          privatizedPayload: unencPriv,
        };
      }

      // 3) Minimal selfDownload variant (always provided)
      const {
        payload: selfPayload,
        priority: selfPriority,
        topic: selfTopic,
        privatizedPayload: selfPriv,
      } = await this.iosPushService.buildAPNsPayload(
        notification,
        userSettings,
        undefined,
        { selfDownload: true },
      );

      // Aggregate privatized payloads so we can still infer
      // which strategies were used (encrypted / unencrypted / selfDownload)
      const aggregatedPrivatized: any[] = [encryptedPrivatized];
      if (unencryptedVariant?.privatizedPayload) {
        aggregatedPrivatized.push(unencryptedVariant.privatizedPayload);
      }
      aggregatedPrivatized.push(selfPriv);

      returnValue = {
        platform: DevicePlatform.IOS,
        privatizedPayload: aggregatedPrivatized,
        payload: {
          encrypted: {
            payload: encryptedPayload,
            priority: encryptedPriority,
            topic: encryptedTopic,
          },
          ...(unencryptedVariant
            ? {
                unencrypted: {
                  payload: unencryptedVariant.payload,
                  priority: unencryptedVariant.priority,
                  topic: unencryptedVariant.topic,
                },
              }
            : {}),
          selfDownload: {
            payload: selfPayload,
            priority: selfPriority,
            topic: selfTopic,
          },
        },
        deviceData: {
          token: device.deviceToken,
        },
        retryWithoutEncEnabled: allowUnencryptedRetryOnPayloadTooLarge,
      };
    }

    if (device.platform === DevicePlatform.ANDROID) {
      const { message: firebaseMessage, privatizedPayload } =
        await this.firebasePushService.buildFirebaseMessage(
          notification,
          [device.deviceToken || ''],
          userSettings,
        );
      returnValue = {
        platform: DevicePlatform.ANDROID,
        privatizedPayload,
        payload: firebaseMessage,
        deviceData: {
          token: device.deviceToken,
        },
      };
    }

    if (device.platform === DevicePlatform.WEB) {
      // WEB
      const { payload: webPayload, privatizedPayload } =
        await this.webPushService.buildWebPayload(notification, userSettings);
      returnValue = {
        platform: DevicePlatform.WEB,
        privatizedPayload,
        payload: webPayload,
        deviceData: {
          endpoint: device.subscriptionFields?.endpoint,
          p256dh: device.subscriptionFields?.p256dh,
          auth: device.subscriptionFields?.auth,
          publicKey: device.publicKey,
          privateKey: device.privateKey,
        },
      };
    }

    return returnValue;
  }

  /**
   * Add postponed prefix to notification title based on locale
   */
  private addPostponedPrefix(notification: Notification): Notification {
    const locale = notification.message?.locale || 'en-EN';
    const postponedPrefix = this.localeService.getTranslatedText(
      locale as any,
      'notifications.postponed' as any,
    );

    // Clone notification and modify title
    const modifiedNotification = { ...notification };
    if (modifiedNotification.message) {
      modifiedNotification.message = {
        ...modifiedNotification.message,
        title: `${postponedPrefix} ${modifiedNotification.message.title}`,
      };
    }

    return modifiedNotification;
  }

  /**
   * Add reminder prefix to notification title based on locale
   */
  private addReminderPrefix(notification: Notification): Notification {
    const locale = notification.message?.locale || 'en-EN';
    const reminderPrefix = this.localeService.getTranslatedText(
      locale as any,
      'notifications.reminder' as any,
    );

    // Deep clone notification and modify title
    const modifiedNotification = {
      ...notification,
      message: notification.message
        ? {
            ...notification.message,
            title: `${reminderPrefix} ${notification.message.title}`,
          }
        : notification.message,
    } as Notification;

    return modifiedNotification;
  }

  /**
   * Resend an existing notification to all user devices
   * Used for postponed notifications
   */
  async resendNotification(
    notification: Notification,
    userId: string,
  ): Promise<PushResult> {
    try {
      // Add postponed prefix to title
      const modifiedNotification = this.addPostponedPrefix(notification);

      const bucketId = modifiedNotification.message?.bucketId;

      // Send push notifications (handles devices, settings, buckets, tracking internally)
      const { successCount, errorCount, snoozedCount, errors } =
        await this.sendPushToDevices(
          [modifiedNotification],
          [userId],
          bucketId,
          false, // skipNotificationTracking = false for postponed notifications
        );

      // Log summary
      const success = successCount > 0;
      this.logger.log(
        `Resend ${notification.id} → ${successCount} sent, ${errorCount} failed, ${snoozedCount} snoozed`,
      );

      return {
        success,
        successCount,
        errorCount,
        errors: errors.length > 0 ? errors : undefined,
      };
    } catch (error: any) {
      this.logger.error(
        `Failed to resend notification ${notification.id}`,
        error,
      );
      return { success: false, error: error.message };
    }
  }

  /**
   * Resend notification as reminder
   * Used for message reminders - similar to postponed but with [Reminder] prefix
   */
  async resendNotificationAsReminder(
    notification: Notification,
    userId: string,
  ): Promise<PushResult> {
    try {
      // Add reminder prefix to title
      const modifiedNotification = this.addReminderPrefix(notification);

      const bucketId = modifiedNotification.message?.bucketId;

      // Send push notifications (handles devices, settings, buckets, tracking internally)
      const { successCount, errorCount, snoozedCount, errors } =
        await this.sendPushToDevices(
          [modifiedNotification],
          [userId],
          bucketId,
          true, // skipNotificationTracking = true for reminders (no event tracking)
        );

      // Log summary
      const success = successCount > 0;
      this.logger.log(
        `Reminder ${notification.id} → ${successCount} sent, ${errorCount} failed, ${snoozedCount} snoozed`,
      );

      return {
        success,
        successCount,
        errorCount,
        errors: errors.length > 0 ? errors : undefined,
      };
    } catch (error: any) {
      this.logger.error(
        `Failed to resend reminder notification ${notification.id}`,
        error,
      );
      return { success: false, error: error.message };
    }
  }
}
