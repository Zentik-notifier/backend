import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminOnlyGuard } from '../auth/guards/admin-only.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RelayLimitsDto, UpdateRelayHubDto } from './dto/relay-devices.dto';
import { RelayDeviceStatus } from './relay-devices.constants';
import { RelayAdminService } from './relay-admin.service';

/** Admin "Relay devices" section: list, revoke, limit overrides, hub policy. */
@ApiTags('Relay devices admin')
@Controller('admin/relay-devices')
@UseGuards(JwtAuthGuard, AdminOnlyGuard)
@ApiBearerAuth()
export class RelayAdminController {
  constructor(private readonly admin: RelayAdminService) {}

  @Get()
  @ApiOperation({ summary: 'List relay devices' })
  list(
    @Query('status') status?: RelayDeviceStatus,
    @Query('appId') appId?: string,
    @Query('hubId') hubId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.list({
      status,
      appId,
      hubId,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('hubs')
  @ApiOperation({ summary: 'List hubs with their policy and device counts' })
  hubs() {
    return this.admin.listHubs();
  }

  @Get(':id')
  @ApiOperation({ summary: 'One relay device, with effective limits' })
  one(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.getDevice(id);
  }

  @Put('hubs/:hubId')
  @ApiOperation({ summary: 'Block, unblock or limit a whole hub' })
  setHub(@Param('hubId') hubId: string, @Body() dto: UpdateRelayHubDto) {
    return this.admin.setHub(hubId, dto);
  }

  @Patch(':id/limits')
  @ApiOperation({ summary: 'Set per-device limit overrides (null = inherit)' })
  limits(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RelayLimitsDto) {
    return this.admin.setDeviceLimits(id, dto);
  }

  @Post(':id/revoke')
  @ApiOperation({ summary: 'Revoke a relay device' })
  revoke(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.revokeDevice(id);
  }
}
