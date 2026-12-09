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

    // Not findAll: that also lists public and admin-visible buckets, which
    // every user sees on a server that has e.g. a public bucket.
    const existing = await this.bucketsService.findOwnedOrShared(userId);

    // Intended: a user who is already in ANY bucket (including one shared with
    // them) gets no default bucket. The only thing we still repair is our own
    // default bucket that lost its token (a crash between the two steps).
    if (existing.length > 0) {
      const ownDefault = existing.find(
        (b) =>
          b.user?.id === userId &&
          b.name === DEFAULT_BUCKET_NAME &&
          b.description === DEFAULT_BUCKET_DESCRIPTION,
      );
      if (
        ownDefault &&
        !(await this.hasOnboardingToken(userId, ownDefault.id))
      ) {
        await this.accessTokenService.createAccessTokenForBucket(
          userId,
          ownDefault.id,
          DEFAULT_TOKEN_NAME,
        );
        this.logger.log(
          `Repaired missing token for default bucket ${ownDefault.id} of user ${userId}`,
        );
        return;
      }
      this.logger.debug(`User ${userId} already has buckets, skipping default`);
      return;
    }

    const bucket = await this.bucketsService.create(userId, {
      name: DEFAULT_BUCKET_NAME,
      description: DEFAULT_BUCKET_DESCRIPTION,
    });
    try {
      await this.accessTokenService.createAccessTokenForBucket(
        userId,
        bucket.id,
        DEFAULT_TOKEN_NAME,
      );
    } catch (error: any) {
      // Compensate so the pair stays all-or-nothing; if even that fails the
      // bucket is left and a later event repairs the token.
      try {
        await this.bucketsService.remove(bucket.id, userId);
      } catch (removeError: any) {
        this.logger.warn(
          `Could not roll back default bucket ${bucket.id}: ${removeError?.message}`,
        );
      }
      throw error;
    }
    this.logger.log(`Created default bucket ${bucket.id} for user ${userId}`);
  }

  private async hasOnboardingToken(
    userId: string,
    bucketId: string,
  ): Promise<boolean> {
    const scope = `message-bucket-creation:${bucketId}`;
    const tokens = await this.accessTokenService.getUserAccessTokens(userId);
    return tokens.some((t) => t.scopes?.includes(scope));
  }
}
