import { NotFoundException } from '@nestjs/common';
import { RelayAdminService } from './relay-admin.service';
import { FakeRepo, makeDevice } from './relay-test-utils';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';
import { RelayLimitsService } from './relay-limits.service';

async function build() {
  const devices = new FakeRepo<RelayDevice>();
  const hubs = new FakeRepo<RelayHub>(['hubId']);
  (devices as any).findAndCount = async () => [
    devices.rows,
    devices.rows.length,
  ];
  const relay = {
    markRevoked: jest.fn(async (d: RelayDevice) => {
      devices.rows.find((r) => r.id === d.id)!.status = 'revoked';
    }),
  };
  (hubs as any).find = async () => hubs.rows;
  // GROUP BY hubId, status over the fake rows (the real statement runs in relay-retention.pg.spec.ts).
  const chain = {
    select: () => chain,
    addSelect: () => chain,
    where: () => chain,
    groupBy: () => chain,
    addGroupBy: () => chain,
    getRawMany: async () => {
      const groups = new Map<
        string,
        { hubId: string; status: string; count: string }
      >();
      for (const d of devices.rows) {
        if (d.hubId === null) continue;
        const key = `${d.hubId}|${d.status}`;
        const group = groups.get(key) ?? {
          hubId: d.hubId,
          status: d.status,
          count: '0',
        };
        group.count = String(Number(group.count) + 1);
        groups.set(key, group);
      }
      return [...groups.values()];
    },
  };
  (devices as any).createQueryBuilder = () => chain;
  const limits = new RelayLimitsService(
    devices as any,
    {
      getNumberValue: async (t: string, d?: number) => d ?? null,
    } as any,
  );
  const device = await devices.save(makeDevice());
  return {
    service: new RelayAdminService(
      devices as any,
      hubs as any,
      relay as any,
      limits,
    ),
    devices,
    hubs,
    relay,
    device,
  };
}

describe('RelayAdminService', () => {
  it('lists devices without any secret field', async () => {
    const { service } = await build();
    const { items } = await service.list({});
    expect(items[0].credentialPrefix).toBe('rdc_abcdef');
    const keys = Object.keys(items[0]);
    for (const secret of [
      'apnsToken',
      'credentialHash',
      'attestPublicKey',
      'attestReceipt',
      'attestKeyId',
      'createdIpHash',
    ]) {
      expect(keys).not.toContain(secret);
    }
  });

  it('revokes a device through the shared revoke path with source admin', async () => {
    const { service, relay, device } = await build();
    const view = await service.revokeDevice(device.id);
    expect(relay.markRevoked).toHaveBeenCalledWith(
      expect.objectContaining({ id: device.id }),
      'admin',
    );
    expect(view.status).toBe('revoked');
  });

  it('sets and clears per-device limit overrides', async () => {
    const { service, devices, device } = await build();
    await service.setDeviceLimits(device.id, { limitDaily: 5, limitBurst: 0 });
    expect(devices.rows[0]).toMatchObject({
      limitDaily: 5,
      limitBurst: 0,
      limitMonthly: null,
    });
    await service.setDeviceLimits(device.id, { limitDaily: null });
    expect(devices.rows[0].limitDaily).toBeNull();
  });

  it('404s for an unknown device', async () => {
    const { service } = await build();
    await expect(
      service.revokeDevice('22222222-2222-4222-8222-222222222222'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks and limits a whole hub, keeping earlier fields on a partial update', async () => {
    const { service, hubs } = await build();
    await service.setHub('hub-0000001', {
      blocked: true,
      limitDaily: 10,
      note: 'abuse',
    });
    await service.setHub('hub-0000001', { limitMonthly: 100 });
    expect(hubs.rows[0]).toMatchObject({
      blocked: true,
      limitDaily: 10,
      limitMonthly: 100,
      note: 'abuse',
    });
    const view = await service.setHub('hub-0000001', { blocked: false });
    expect(view).toMatchObject({
      blocked: false,
      deviceCount: 1,
      activeDeviceCount: 1,
    });
  });

  it('returns the enriched shape from list and from getDevice', async () => {
    const { service, devices, hubs } = await build();
    await hubs.save({
      hubId: 'hub-0000001',
      blocked: false,
      limitBurst: null,
      limitDaily: 50,
      limitMonthly: null,
      note: null,
    } as RelayHub);
    Object.assign(devices.rows[0], {
      appVersion: '1.4.2',
      tokenKind: 'apns',
      limitBurst: 5,
      lastFailureAt: new Date('2026-12-02T00:00:00Z'),
      lastFailureReason: 'TooManyRequests',
    });
    const expected = {
      appVersion: '1.4.2',
      tokenKind: 'apns',
      lastFailureAt: new Date('2026-12-02T00:00:00Z'),
      lastFailureReason: 'TooManyRequests',
      effectiveLimits: {
        burst: 5,
        daily: 50,
        monthly: 20000,
        source: { burst: 'device', daily: 'hub', monthly: 'global' },
      },
      throttledUntil: null,
    };
    const view = await service.getDevice(devices.rows[0].id);
    expect(view).toMatchObject(expected);
    const { items } = await service.list({});
    expect(items[0]).toMatchObject(expected);
  });

  it('reports throttledUntil as ISO when the limiter refuses the device', async () => {
    const { service, devices } = await build();
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    Object.assign(devices.rows[0], {
      limitDaily: 2,
      pushCountDay: 2,
      pushDayStart: today,
    });
    const view = await service.getDevice(devices.rows[0].id);
    expect(view.throttledUntil).toBe(
      new Date(today.getTime() + 86_400_000).toISOString(),
    );
  });

  it('list reads the global settings once and only the page hubs', async () => {
    const { service, devices, hubs } = await build();
    await devices.save(makeDevice({ id: 'b', hubId: 'hub-0000002' }));
    await devices.save(makeDevice({ id: 'c', hubId: 'hub-0000002' }));
    const reads = jest.spyOn(
      (service as any).limits.settings,
      'getNumberValue',
    );
    const find = jest.spyOn(hubs, 'find');
    await service.list({});
    expect(reads).toHaveBeenCalledTimes(3);
    expect(find).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(find.mock.calls[0][0])).toContain('hub-0000002');
  });

  it('getDevice 404s for an unknown device', async () => {
    const { service } = await build();
    await expect(
      service.getDevice('22222222-2222-4222-8222-222222222222'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists hubs with active, gone and revoked counts apart, keeping the older fields', async () => {
    const { service, devices } = await build();
    let n = 0;
    const add = (over: Partial<RelayDevice>) => {
      n += 1;
      devices.rows.push(
        makeDevice({ id: `33333333-3333-4333-8333-${n}`, ...over }),
      );
    };
    add({ status: 'revoked' });
    add({ status: 'revoked' });
    add({ status: 'gone' });
    add({ status: 'active', hubId: 'hub-0000002' });
    add({ status: 'active', hubId: null });

    expect(await service.listHubs()).toEqual([
      expect.objectContaining({
        hubId: 'hub-0000001',
        deviceCount: 4,
        activeDeviceCount: 1,
        goneDeviceCount: 1,
        revokedDeviceCount: 2,
      }),
      expect.objectContaining({
        hubId: 'hub-0000002',
        deviceCount: 1,
        activeDeviceCount: 1,
        goneDeviceCount: 0,
        revokedDeviceCount: 0,
      }),
    ]);
  });

  it('keeps a blocked hub in the list when it has no device left', async () => {
    const { service, devices } = await build();
    await service.setHub('hub-0000009', { blocked: true });
    devices.rows = [];

    expect(await service.listHubs()).toEqual([
      expect.objectContaining({
        hubId: 'hub-0000009',
        blocked: true,
        deviceCount: 0,
        activeDeviceCount: 0,
        goneDeviceCount: 0,
        revokedDeviceCount: 0,
      }),
    ]);
  });

  it('setHub answers with the same split counts as the list', async () => {
    const { service, devices } = await build();
    devices.rows.push(
      makeDevice({ id: '33333333-3333-4333-8333-9', status: 'revoked' }),
    );
    expect(await service.setHub('hub-0000001', { note: 'n' })).toMatchObject({
      deviceCount: 2,
      activeDeviceCount: 1,
      goneDeviceCount: 0,
      revokedDeviceCount: 1,
    });
  });
});
