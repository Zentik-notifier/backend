import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  RELAY_APP_VERSION_MAX,
  RELAY_LIVE_ACTIVITY_ID_PATTERN,
  RELAY_PUSH_TYPES,
  RELAY_VOIP_TOKEN_KINDS,
  type RelayVoipTokenKind,
  RelayPushType,
} from '../relay-devices.constants';

const APP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{2,150}$/;
const APNS_TOKEN_PATTERN = /^[0-9a-fA-F]{32,512}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
const HUB_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class RegisterRelayDeviceDto {
  @ApiProperty({ description: 'App Attest key id (base64)' })
  @IsString()
  @Matches(BASE64_PATTERN)
  keyId!: string;

  @ApiProperty({ description: 'App Attest attestation object (base64)' })
  @IsString()
  @Matches(BASE64_PATTERN)
  attestation!: string;

  @ApiProperty({ description: 'Challenge from POST /relay/challenge' })
  @IsString()
  @Matches(CHALLENGE_PATTERN)
  challenge!: string;

  @ApiProperty({ example: 'app.dominevo.viewer' })
  @IsString()
  @Matches(APP_ID_PATTERN)
  appId!: string;

  @ApiProperty({ description: 'APNs device token (hex)' })
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  apnsToken!: string;

  @ApiPropertyOptional({ description: 'Anonymous hub id chosen by the hub' })
  @IsOptional()
  @IsString()
  @Matches(HUB_ID_PATTERN)
  hubId?: string;

  @ApiPropertyOptional({
    description: 'Client app version; informational, not part of any signature',
    maxLength: RELAY_APP_VERSION_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RELAY_APP_VERSION_MAX)
  appVersion?: string;
}

export class UpdateRelayDeviceDto {
  @ApiPropertyOptional({ description: 'New APNs device token (hex)' })
  @IsOptional()
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  apnsToken?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'PushKit (VoIP) token (hex); null withdraws it',
  })
  @IsOptional()
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  voipToken?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Push-to-talk (PTChannel) ephemeral push token (hex); null withdraws it',
  })
  @IsOptional()
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  pushToTalkToken?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Watch app PushKit (VoIP) token (hex); null withdraws it',
  })
  @IsOptional()
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  watchVoipToken?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'WidgetKit push token (hex); null withdraws it',
  })
  @IsOptional()
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  widgetToken?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'ActivityKit push-to-start token (hex); null withdraws it and forgets the running activities',
  })
  @IsOptional()
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  liveActivityStartToken?: string | null;

  @ApiPropertyOptional({
    description: 'Client app version; informational, not part of any signature',
    maxLength: RELAY_APP_VERSION_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RELAY_APP_VERSION_MAX)
  appVersion?: string;
}

export class RelayLiveActivityTokenDto {
  @ApiProperty({ description: 'The update token of this Live Activity (hex)' })
  @IsString()
  @Matches(APNS_TOKEN_PATTERN)
  token!: string;
}

export class RelayPushDto {
  @ApiProperty({
    description: 'APNs payload: opaque envelope `e` plus a neutral aps alert',
  })
  @IsObject()
  payload!: Record<string, unknown>;

  @ApiPropertyOptional({ enum: [5, 10] })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(10)
  priority?: number;

  @ApiPropertyOptional({ enum: RELAY_PUSH_TYPES, default: 'alert' })
  @IsOptional()
  @IsIn(RELAY_PUSH_TYPES)
  pushType?: RelayPushType;

  @ApiPropertyOptional({
    enum: RELAY_VOIP_TOKEN_KINDS,
    description: 'On a voip push: send to the Watch app token instead',
  })
  @IsOptional()
  @IsIn(RELAY_VOIP_TOKEN_KINDS)
  tokenKind?: RelayVoipTokenKind;

  @ApiPropertyOptional({
    description: 'apns-expiration, UTC epoch seconds (0 = do not store)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  expiration?: number;

  @ApiPropertyOptional({
    description:
      'apns-collapse-id of an alert push: a newer push with the same id replaces the older on the lock screen. At most 64 bytes.',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Matches(/^[\x21-\x7e]{1,64}$/, {
    message: 'collapseId must be 1-64 printable ASCII characters',
  })
  collapseId?: string;

  @ApiPropertyOptional({
    description:
      'On a liveactivity update or end: which activity, as the start answered it',
  })
  @IsOptional()
  @IsString()
  @Matches(RELAY_LIVE_ACTIVITY_ID_PATTERN)
  activityId?: string;
}

export class RelayLimitsDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Per minute; null = inherit, 0 = unlimited',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  limitBurst?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  limitDaily?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  limitMonthly?: number | null;
}

export class UpdateRelayHubDto extends RelayLimitsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  blocked?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

export interface RelayRegisteredDto {
  relayDeviceId: string;
  sendCredential: string;
}

export interface RelayChallengeDto {
  challenge: string;
  expiresAt: string;
}
