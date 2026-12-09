import { Field, InputType, Int } from '@nestjs/graphql';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export const CLIENT_METRIC_KINDS = ['sync', 'hang', 'crash', 'boot'] as const;
export type ClientMetricKind = (typeof CLIENT_METRIC_KINDS)[number];
export const CLIENT_METRIC_MESSAGE_MAX = 2000;

@InputType()
export class ClientMetricsInput {
  @Field()
  @IsIn(CLIENT_METRIC_KINDS)
  kind: string;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  durationMs?: number;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  payloadBytes?: number;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  itemCount?: number;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  appVersion?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  platform?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(CLIENT_METRIC_MESSAGE_MAX)
  message?: string;
}
