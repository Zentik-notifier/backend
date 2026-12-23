import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, In, Repository } from 'typeorm';
import { RelayLimitsDto, UpdateRelayHubDto } from './dto/relay-devices.dto';
import { RelayDeviceStatus, RelayTokenKind } from './relay-devices.constants';
import { RelayDevice } from './relay-device.entity';
import { RelayDevicesService } from './relay-devices.service';
import { RelayHub } from './relay-hub.entity';
import {
  GlobalRelayLimits,
  RelayLimitSources,
  RelayLimits,
  RelayLimitsService,
} from './relay-limits.service';

/** Admin view of a relay device: counters and the credential prefix only. */
export interface RelayDeviceAdminView {
  id: string;
  platform: string;
  appId: string;
  environment: string;
  hubId: string | null;
  status: RelayDeviceStatus;
  credentialPrefix: string;
  createdAt: Date;
  lastSeenAt: Date;
  lastPushAt: Date | null;
  pushCount: number;
  pushCountDay: number;
  pushCountMonth: number;
  failedCount: number;
  lastFailureAt: Date | null;
  lastFailureReason: string | null;
  appVersion: string | null;
  tokenKind: RelayTokenKind;
  /** Server-resolved caps (0 = unlimited); `source` is per field. */
  effectiveLimits: RelayEffectiveLimits;
  /** ISO time until which the limiter refuses this device, else null. */
  throttledUntil: string | null;
  limitBurst: number | null;
  limitDaily: number | null;
  limitMonthly: number | null;
  revokedAt: Date | null;
  revokedReason: string | null;
}

export interface RelayEffectiveLimits extends RelayLimits {
  source: RelayLimitSources;
}

export interface RelayDeviceListQuery {
  status?: RelayDeviceStatus;
  appId?: string;
  hubId?: string;
  page?: number;
  limit?: number;
}

export interface RelayDeviceListResult {
  items: RelayDeviceAdminView[];
  total: number;
  page: number;
  limit: number;
}

export interface RelayHubAdminView {
  hubId: string;
  blocked: boolean;
  limitBurst: number | null;
  limitDaily: number | null;
  limitMonthly: number | null;
  note: string | null;
  /** Every stored device of the hub, whatever its status. */
  deviceCount: number;
  activeDeviceCount: number;
  /** Dropped by APNs; the phone revives it with a fresh token. */
  goneDeviceCount: number;
  /** Revoked and not yet deleted by the retention cleanup. */
  revokedDeviceCount: number;
}

interface RelayHubCounts {
  active: number;
  gone: number;
  revoked: number;
}

const NO_DEVICES: RelayHubCounts = { active: 0, gone: 0, revoked: 0 };

const MAX_PAGE_SIZE = 200;

function toView(
  device: RelayDevice,
  effectiveLimits: RelayEffectiveLimits,
  throttledUntil: Date | null,
): RelayDeviceAdminView {
  return {
    id: device.id,
    platform: device.platform,
    appId: device.appId,
    environment: device.environment,
    hubId: device.hubId,
    status: device.status,
    credentialPrefix: device.credentialPrefix,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    lastPushAt: device.lastPushAt,
    pushCount: device.pushCount,
    pushCountDay: device.pushCountDay,
    pushCountMonth: device.pushCountMonth,
    failedCount: device.failedCount,
    lastFailureAt: device.lastFailureAt,
    lastFailureReason: device.lastFailureReason,
    appVersion: device.appVersion,
    tokenKind: device.tokenKind,
    effectiveLimits,
    throttledUntil: throttledUntil ? throttledUntil.toISOString() : null,
    limitBurst: device.limitBurst,
    limitDaily: device.limitDaily,
    limitMonthly: device.limitMonthly,
    revokedAt: device.revokedAt,
    revokedReason: device.revokedReason,
  };
}

function limitPatch(dto: RelayLimitsDto): Partial<RelayLimitsDto> {
  const patch: Partial<RelayLimitsDto> = {};
  if (dto.limitBurst !== undefined) patch.limitBurst = dto.limitBurst;
  if (dto.limitDaily !== undefined) patch.limitDaily = dto.limitDaily;
  if (dto.limitMonthly !== undefined) patch.limitMonthly = dto.limitMonthly;
  return patch;
}

@Injectable()
export class RelayAdminService {
  constructor(
    @InjectRepository(RelayDevice)
    private readonly devices: Repository<RelayDevice>,
    @InjectRepository(RelayHub)
    private readonly hubs: Repository<RelayHub>,
    private readonly relay: RelayDevicesService,
    private readonly limits: RelayLimitsService,
  ) {}

  async list(query: RelayDeviceListQuery): Promise<RelayDeviceListResult> {
    const where: FindOptionsWhere<RelayDevice> = {};
    if (query.status) where.status = query.status;
    if (query.appId) where.appId = query.appId;
    if (query.hubId) where.hubId = query.hubId;
    const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_PAGE_SIZE);
    const page = Math.max(query.page ?? 1, 1);
    const [items, total] = await this.devices.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    const hubIds = [
      ...new Set(items.flatMap((d) => (d.hubId ? [d.hubId] : []))),
    ];
    const policies = new Map(
      (hubIds.length > 0
        ? await this.hubs.find({ where: { hubId: In(hubIds) } })
        : []
      ).map((hub) => [hub.hubId, hub]),
    );
    const globals = await this.limits.globalLimits();
    const views = await Promise.all(
      items.map((d) =>
        this.view(d, d.hubId ? (policies.get(d.hubId) ?? null) : null, globals),
      ),
    );
    return { items: views, total, page, limit };
  }

  async getDevice(id: string): Promise<RelayDeviceAdminView> {
    return this.viewOf(await this.requireDevice(id));
  }

  async setDeviceLimits(
    id: string,
    dto: RelayLimitsDto,
  ): Promise<RelayDeviceAdminView> {
    const device = await this.requireDevice(id);
    await this.devices.update(id, limitPatch(dto));
    return this.viewOf({ ...device, ...limitPatch(dto) });
  }

  async revokeDevice(id: string): Promise<RelayDeviceAdminView> {
    const device = await this.requireDevice(id);
    if (device.status !== 'revoked') {
      await this.relay.markRevoked(device, 'admin');
    }
    return this.viewOf(await this.requireDevice(id));
  }

  async listHubs(): Promise<RelayHubAdminView[]> {
    const countsByHub = await this.countsByHub();
    const policies = await this.hubs.find();
    const policyByHub = new Map(policies.map((p) => [p.hubId, p]));

    const views = new Map<string, RelayHubAdminView>();
    for (const [hubId, counts] of countsByHub) {
      views.set(hubId, this.hubView(hubId, policyByHub.get(hubId), counts));
    }
    // A hub with a policy and no device left (all deleted) stays listed, blocked or not.
    for (const policy of policies) {
      if (!views.has(policy.hubId)) {
        views.set(policy.hubId, this.hubView(policy.hubId, policy, NO_DEVICES));
      }
    }
    return [...views.values()].sort((a, b) => a.hubId.localeCompare(b.hubId));
  }

  /** Devices per hub and status, one grouped read; `hubId` narrows it to one hub. */
  private async countsByHub(
    hubId?: string,
  ): Promise<Map<string, RelayHubCounts>> {
    const query = this.devices
      .createQueryBuilder('d')
      .select('d.hubId', 'hubId')
      .addSelect('d.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where(hubId === undefined ? 'd.hubId IS NOT NULL' : 'd.hubId = :hubId', {
        hubId,
      })
      .groupBy('d.hubId')
      .addGroupBy('d.status');
    const rows = await query.getRawMany<{
      hubId: string;
      status: RelayDeviceStatus;
      count: string;
    }>();
    const byHub = new Map<string, RelayHubCounts>();
    for (const row of rows) {
      const counts = byHub.get(row.hubId) ?? { ...NO_DEVICES };
      counts[row.status] += Number(row.count);
      byHub.set(row.hubId, counts);
    }
    return byHub;
  }

  /** Block or limit a whole hub; a block only stops sends, devices stay intact. */
  async setHub(
    hubId: string,
    dto: UpdateRelayHubDto,
  ): Promise<RelayHubAdminView> {
    const existing = await this.hubs.findOne({ where: { hubId } });
    const next = this.hubs.create({
      hubId,
      blocked: existing?.blocked ?? false,
      limitBurst: existing?.limitBurst ?? null,
      limitDaily: existing?.limitDaily ?? null,
      limitMonthly: existing?.limitMonthly ?? null,
      note: existing?.note ?? null,
      ...limitPatch(dto),
      ...(dto.blocked !== undefined ? { blocked: dto.blocked } : {}),
      ...(dto.note !== undefined ? { note: dto.note } : {}),
    });
    const saved = await this.hubs.save(next);
    const counts = (await this.countsByHub(hubId)).get(hubId) ?? NO_DEVICES;
    return this.hubView(hubId, saved, counts);
  }

  private hubView(
    hubId: string,
    policy: RelayHub | undefined,
    counts: RelayHubCounts,
  ): RelayHubAdminView {
    return {
      hubId,
      blocked: policy?.blocked ?? false,
      limitBurst: policy?.limitBurst ?? null,
      limitDaily: policy?.limitDaily ?? null,
      limitMonthly: policy?.limitMonthly ?? null,
      note: policy?.note ?? null,
      deviceCount: counts.active + counts.gone + counts.revoked,
      activeDeviceCount: counts.active,
      goneDeviceCount: counts.gone,
      revokedDeviceCount: counts.revoked,
    };
  }

  private async viewOf(device: RelayDevice): Promise<RelayDeviceAdminView> {
    const hub = device.hubId
      ? await this.hubs.findOne({ where: { hubId: device.hubId } })
      : null;
    return this.view(device, hub);
  }

  private async view(
    device: RelayDevice,
    hub: RelayHub | null,
    globals?: GlobalRelayLimits,
  ): Promise<RelayDeviceAdminView> {
    const resolved = await this.limits.resolveLimitsWithSource(
      device,
      hub,
      globals,
    );
    return toView(
      device,
      { ...resolved.limits, source: resolved.source },
      this.limits.throttledUntil(device, resolved.limits),
    );
  }

  private async requireDevice(id: string): Promise<RelayDevice> {
    const device = await this.devices.findOne({ where: { id } });
    if (!device) {
      throw new NotFoundException();
    }
    return device;
  }
}
