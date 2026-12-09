import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthModule } from '../auth/auth.module';
import { CommonModule } from '../common/common.module';
import { Bucket } from '../entities/bucket.entity';
import { ExternalNotifySystem } from '../entities/external-notify-system.entity';
import { User } from '../entities/user.entity';
import { UserBucket } from '../entities/user-bucket.entity';
import { EntityPermissionModule } from '../entity-permission/entity-permission.module';
import { EventsModule } from '../events/events.module';
import { ExternalNotifySystemModule } from '../external-notify-system/external-notify-system.module';
import { BucketsController } from './buckets.controller';
import { BucketsService } from './buckets.service';
import { DefaultBucketListener } from './default-bucket.listener';
import { UserBucketResolver } from './user-bucket.resolver';

@Module({
  imports: [
    TypeOrmModule.forFeature([Bucket, User, UserBucket, ExternalNotifySystem]),
    forwardRef(() => ExternalNotifySystemModule),
    AuthModule,
    EntityPermissionModule,
    EventsModule,
    AttachmentsModule,
    CommonModule,
  ],
  controllers: [BucketsController],
  providers: [BucketsService, UserBucketResolver, DefaultBucketListener],
  exports: [BucketsService],
})
export class BucketsModule {}
