import { DataSource } from 'typeorm';
import { RelayAdminService } from './relay-admin.service';
import { RelayChallenge } from './relay-challenge.entity';
import { RelayDevice } from './relay-device.entity';
import { RelayDevicesService } from './relay-devices.service';
import { RelayHub } from './relay-hub.entity';
import { makeActivities, makeDevice } from './relay-test-utils';

/**
 * Proves the retention delete and the grouped hub counts on a real Postgres.
 * Opt in with RELAY_TEST_PG_URL (a THROWAWAY database, as in
 * relay-limits.pg.spec.ts). Skipped otherwise.
 */
const url = process.env.RELAY_TEST_PG_URL;
const suite = url ? describe : describe.skip;
if (!url) {
  process.stderr.write(
    'relay-retention.pg.spec skipped: RELAY_TEST_PG_URL is not set (needs a throwaway Postgres)\n',
  );
}

suite('relay device retention and hub counts (Postgres)', () => {
  let ds: DataSource;
  const NOW = new Date('2026-12-23T12:00:00Z');
  const daysAgo = (days: number) =>
    new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
  let seq = 0;

  const insert = (over: Partial<RelayDevice>) => {
    seq += 1;
    const repo = ds.getRepository(RelayDevice);
    return repo.save(
      repo.create({
        ...makeDevice({
          id: undefined,
          attestKeyId: `retention-key-${seq}`,
          credentialHash: `retention-hash-${seq}`,
          ...over,
        }),
      }),
    );
  };

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url,
      entities: [RelayDevice, RelayChallenge, RelayHub],
      synchronize: true,
    });
    await ds.initialize();
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM relay_devices');
    await ds.query('DELETE FROM relay_hubs');
  });
  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query(
        'DROP TABLE IF EXISTS relay_devices, relay_challenges, relay_hubs',
      );
    }
    await ds?.destroy();
  });

  const relayService = () =>
    new RelayDevicesService(
      ds.getRepository(RelayDevice),
      ds.getRepository(RelayChallenge),
      ds.getRepository(RelayHub),
      {} as any,
      {} as any,
      {} as any,
      makeActivities().activities,
    );

  it('deletes only rows revoked before the cutoff, across batches', async () => {
    const old = await Promise.all(
      Array.from({ length: 5 }, () =>
        insert({ status: 'revoked', revokedAt: daysAgo(31) }),
      ),
    );
    const kept = [
      await insert({ status: 'revoked', revokedAt: daysAgo(29) }),
      await insert({ status: 'active', revokedAt: null }),
      await insert({ status: 'gone', revokedAt: daysAgo(90) }),
      await insert({ status: 'active', revokedAt: daysAgo(90) }),
      await insert({ status: 'revoked', revokedAt: null }),
    ];

    const result = await relayService().purgeRevokedDevices(NOW, {
      batchSize: 2,
      maxBatches: 10,
    });

    expect(result).toEqual({ deleted: 5, undated: 1 });
    const left = await ds.getRepository(RelayDevice).find();
    expect(left.map((d) => d.id).sort()).toEqual(kept.map((d) => d.id).sort());
    expect(left.some((d) => old.some((o) => o.id === d.id))).toBe(false);
  });

  it('stops at the batch bound and finishes on the next run', async () => {
    await Promise.all(
      Array.from({ length: 5 }, () =>
        insert({ status: 'revoked', revokedAt: daysAgo(40) }),
      ),
    );
    const bounds = { batchSize: 2, maxBatches: 2 };
    expect(
      (await relayService().purgeRevokedDevices(NOW, bounds)).deleted,
    ).toBe(4);
    expect(
      (await relayService().purgeRevokedDevices(NOW, bounds)).deleted,
    ).toBe(1);
  });

  it('counts a hub per status, and keeps a blocked hub with no device', async () => {
    await insert({ status: 'active', hubId: 'hub-0000001' });
    await insert({ status: 'gone', hubId: 'hub-0000001' });
    await insert({ status: 'revoked', hubId: 'hub-0000001' });
    await insert({ status: 'revoked', hubId: 'hub-0000001' });
    await insert({ status: 'revoked', hubId: 'hub-0000002' });
    await insert({ status: 'active', hubId: null });
    const admin = new RelayAdminService(
      ds.getRepository(RelayDevice),
      ds.getRepository(RelayHub),
      {} as any,
      {} as any,
    );
    await admin.setHub('hub-0000003', { blocked: true });

    expect(await admin.listHubs()).toEqual([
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
        activeDeviceCount: 0,
        goneDeviceCount: 0,
        revokedDeviceCount: 1,
      }),
      expect.objectContaining({
        hubId: 'hub-0000003',
        blocked: true,
        deviceCount: 0,
        revokedDeviceCount: 0,
      }),
    ]);
    expect(await admin.setHub('hub-0000001', { note: 'n' })).toMatchObject({
      deviceCount: 4,
      activeDeviceCount: 1,
      goneDeviceCount: 1,
      revokedDeviceCount: 2,
    });
  });
});
