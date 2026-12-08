import { NotFoundException } from '@nestjs/common';
import { RelayAdminService } from './relay-admin.service';
import { FakeRepo, makeDevice } from './relay-test-utils';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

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
  const device = await devices.save(makeDevice());
  return {
    service: new RelayAdminService(devices as any, hubs as any, relay as any),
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
});
