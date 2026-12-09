import { Field, InputType, Int, ObjectType } from '@nestjs/graphql';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Notification } from '../../entities/notification.entity';

export const NOTIFICATIONS_PAGE_DEFAULT_LIMIT = 200;
export const NOTIFICATIONS_PAGE_MAX_LIMIT = 500;

@InputType()
export class NotificationCursorInput {
  @Field()
  @Type(() => Date)
  @IsDate()
  createdAt: Date;

  @Field()
  @IsString()
  id: string;
}

@InputType()
export class NotificationsPageInput {
  @Field(() => NotificationCursorInput, { nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationCursorInput)
  after?: NotificationCursorInput;

  @Field({ nullable: true })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  createdAfter?: Date;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(NOTIFICATIONS_PAGE_MAX_LIMIT)
  limit?: number;
}

@ObjectType()
export class NotificationCursor {
  @Field()
  createdAt: Date;

  @Field()
  id: string;
}

@ObjectType()
export class NotificationsPage {
  @Field(() => [Notification])
  items: Notification[];

  @Field(() => NotificationCursor, { nullable: true })
  nextCursor?: NotificationCursor | null;

  @Field()
  hasMore: boolean;
}
