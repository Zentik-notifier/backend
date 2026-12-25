import {
  Body,
  Controller,
  Delete,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import {
  RegisterRelayDeviceDto,
  RelayChallengeDto,
  RelayLiveActivityTokenDto,
  RelayPushDto,
  RelayRegisteredDto,
  UpdateRelayDeviceDto,
} from './dto/relay-devices.dto';
import { extractRelayBearer } from './relay-credential.util';
import {
  RELAY_CHALLENGE_THROTTLE,
  RELAY_REGISTER_THROTTLE,
} from './relay-devices.constants';
import {
  RelayDevicesService,
  RelayRequestContext,
} from './relay-devices.service';
import { RelayFeatureGuard } from './relay-feature.guard';
import { RelayPushService } from './relay-push.service';

type RawBodyRequest = Request & { rawBody?: Buffer };

function contextOf(
  req: RawBodyRequest,
  headers: Record<string, string | undefined>,
): RelayRequestContext {
  return {
    method: req.method,
    path: req.originalUrl.split('?')[0],
    rawBody: req.rawBody,
    challenge: headers['x-relay-challenge'],
    assertion: headers['x-relay-assertion'],
    bearer: extractRelayBearer(headers['authorization']),
  };
}

/**
 * Public relay endpoints. No user session: the phone proves itself with App
 * Attest, the hub with the per-device `rdc_` credential. Gated by the
 * RelayDevicesEnabled flag (404 when off).
 */
@ApiTags('Relay devices')
@Controller('relay')
@UseGuards(RelayFeatureGuard)
export class RelayDevicesController {
  constructor(
    private readonly relay: RelayDevicesService,
    private readonly push: RelayPushService,
  ) {}

  @Post('challenge')
  @HttpCode(200)
  @Throttle({ default: RELAY_CHALLENGE_THROTTLE })
  @ApiOperation({ summary: 'Get a single-use App Attest challenge' })
  challenge(): Promise<RelayChallengeDto> {
    return this.relay.createChallenge();
  }

  @Post('devices')
  @Throttle({ default: RELAY_REGISTER_THROTTLE })
  @ApiOperation({ summary: 'Register a phone (App Attest attestation)' })
  register(
    @Body() dto: RegisterRelayDeviceDto,
    @Req() req: RawBodyRequest,
  ): Promise<RelayRegisteredDto> {
    return this.relay.register(dto, req.ip ?? 'unknown');
  }

  @Patch('devices/:id')
  @ApiOperation({
    summary:
      'Update the APNs, VoIP, push-to-talk, watch, widget and/or Live Activity start tokens (App Attest assertion)',
  })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRelayDeviceDto,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.relay.updateToken(
      id,
      {
        apnsToken: dto.apnsToken,
        voipToken: dto.voipToken,
        pushToTalkToken: dto.pushToTalkToken,
        watchVoipToken: dto.watchVoipToken,
        widgetToken: dto.widgetToken,
        liveActivityStartToken: dto.liveActivityStartToken,
        appVersion: dto.appVersion,
      },
      contextOf(req, headers),
    );
  }

  @Put('devices/:id/activities/:activityId')
  @ApiOperation({
    summary:
      'Report the update token of a Live Activity (App Attest assertion)',
  })
  setActivityToken(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('activityId') activityId: string,
    @Body() dto: RelayLiveActivityTokenDto,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.relay.setActivityToken(
      id,
      activityId,
      dto.token,
      contextOf(req, headers),
    );
  }

  @Delete('devices/:id/activities/:activityId')
  @ApiOperation({
    summary: 'A Live Activity ended or was dismissed (App Attest assertion)',
  })
  dropActivity(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('activityId') activityId: string,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.relay.dropActivity(id, activityId, contextOf(req, headers));
  }

  @Post('devices/:id/credential')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Rotate the send credential (App Attest assertion)',
  })
  rotate(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.relay.rotateCredential(id, contextOf(req, headers));
  }

  @Delete('devices/:id')
  @ApiOperation({
    summary:
      'Revoke a device (App Attest assertion, or that device credential)',
  })
  revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: RawBodyRequest,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.relay.revoke(id, contextOf(req, headers));
  }

  @Post('push')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a push to the device that owns the credential',
  })
  send(
    @Body() dto: RelayPushDto,
    @Headers('authorization') authorization: string | undefined,
  ) {
    const credential = extractRelayBearer(authorization);
    if (!credential) {
      throw new UnauthorizedException('credential required');
    }
    return this.push.push(credential, dto);
  }
}
