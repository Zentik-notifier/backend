import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AccessTokenService } from '../auth/access-token.service';
import {
  USER_REGISTERED_EVENT,
  UserRegisteredPayload,
} from '../auth/user-registered.event';
import { BucketsService } from './buckets.service';

export const DEFAULT_BUCKET_NAME = 'My First Bucket';
export const DEFAULT_BUCKET_DESCRIPTION = 'Bucket created during onboarding';
export const DEFAULT_TOKEN_NAME = 'Onboarding Token';

/**
 * Gives every newly registered user a first bucket and a token scoped to send
 * to it. Idempotent: skipped when the user already has any bucket.
 */
@Injectable()
export class DefaultBucketListener {
  private readonly logger = new Logger(DefaultBucketListener.name);

  constructor(
    private readonly bucketsService: BucketsService,
    private readonly accessTokenService: AccessTokenService,
  ) {}

  @OnEvent(USER_REGISTERED_EVENT, { suppressErrors: false })
  async handleUserRegistered(payload: UserRegisteredPayload): Promise<void> {
    const { userId } = payload;

    const existing = await this.bucketsService.findAll(userId);
    if (existing.length > 0) {
      this.logger.debug(`User ${userId} already has buckets, skipping default`);
      return;
    }

    const bucket = await this.bucketsService.create(userId, {
      name: DEFAULT_BUCKET_NAME,
      description: DEFAULT_BUCKET_DESCRIPTION,
    });
    await this.accessTokenService.createAccessTokenForBucket(
      userId,
      bucket.id,
      DEFAULT_TOKEN_NAME,
    );
    this.logger.log(`Created default bucket ${bucket.id} for user ${userId}`);
  }
}
