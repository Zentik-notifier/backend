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
  deviceCount: number;
  activeDeviceCount: number;
}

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
    const counts = await this.devices
      .createQueryBuilder('d')
      .select('d.hubId', 'hubId')
      .addSelect('COUNT(*)', 'total')
      .addSelect(
        `SUM(CASE WHEN d.status = 'active' THEN 1 ELSE 0 END)`,
        'active',
      )
      .where('d.hubId IS NOT NULL')
      .groupBy('d.hubId')
      .getRawMany<{ hubId: string; total: string; active: string }>();
    const policies = await this.hubs.find();
    const policyByHub = new Map(policies.map((p) => [p.hubId, p]));

    const views = new Map<string, RelayHubAdminView>();
    for (const row of counts) {
      views.set(
        row.hubId,
        this.hubView(row.hubId, policyByHub.get(row.hubId), {
          total: Number(row.total),
          active: Number(row.active),
        }),
      );
    }
    for (const policy of policies) {
      if (!views.has(policy.hubId)) {
        views.set(
          policy.hubId,
          this.hubView(policy.hubId, policy, { total: 0, active: 0 }),
        );
      }
    }
    return [...views.values()].sort((a, b) => a.hubId.localeCompare(b.hubId));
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
    const [total, active] = await Promise.all([
      this.devices.count({ where: { hubId } }),
      this.devices.count({ where: { hubId, status: 'active' } }),
    ]);
    return this.hubView(hubId, saved, { total, active });
  }

  private hubView(
    hubId: string,
    policy: RelayHub | undefined,
    counts: { total: number; active: number },
  ): RelayHubAdminView {
    return {
      hubId,
      blocked: policy?.blocked ?? false,
      limitBurst: policy?.limitBurst ?? null,
      limitDaily: policy?.limitDaily ?? null,
      limitMonthly: policy?.limitMonthly ?? null,
      note: policy?.note ?? null,
      deviceCount: counts.total,
      activeDeviceCount: counts.active,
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
