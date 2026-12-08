import { DataSource } from 'typeorm';
import { RelayChallenge } from './relay-challenge.entity';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';
import { RelayLimitsService } from './relay-limits.service';
import { makeDevice } from './relay-test-utils';

/**
 * Proves the atomic cap statement on a real Postgres. Opt in with
 * RELAY_TEST_PG_URL=postgres://user:pass@host:port/db (a THROWAWAY database:
 * the three relay tables are created by synchronize and dropped afterwards). Skipped otherwise.
 */
const url = process.env.RELAY_TEST_PG_URL;
const suite = url ? describe : describe.skip;
if (!url) {
  process.stderr.write(
    'relay-limits.pg.spec skipped: RELAY_TEST_PG_URL is not set (needs a throwaway Postgres)\n',
  );
}

suite('RelayLimitsService atomic caps (Postgres)', () => {
  let ds: DataSource;
  let service: RelayLimitsService;
  const NOW = new Date('2026-12-08T12:00:00Z');

  const settings = (daily: number, monthly: number) =>
    ({
      getNumberValue: async (t: string) =>
        t === 'RateLimitRelayDaily'
          ? daily
          : t === 'RateLimitRelayMonthly'
            ? monthly
            : 0,
    }) as any;

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url,
      entities: [RelayDevice, RelayChallenge, RelayHub],
      synchronize: true,
    });
    await ds.initialize();
  });
  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query(
        'DROP TABLE IF EXISTS relay_devices, relay_challenges, relay_hubs',
      );
    }
    await ds?.destroy();
  });

  it('50 concurrent sends against a daily cap of 10 allow exactly 10', async () => {
    const repo = ds.getRepository(RelayDevice);
    service = new RelayLimitsService(repo, settings(10, 0));
    const saved = await repo.save(
      repo.create({
        ...makeDevice({
          id: undefined,
          attestKeyId: 'k1',
          credentialHash: 'h1',
        }),
      }),
    );
    const results = await Promise.all(
      Array.from({ length: 50 }, () => service.consume(saved, null, NOW)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(
      results.filter((r) => !r.allowed && r.scope === 'daily'),
    ).toHaveLength(40);
    const row = await repo.findOneByOrFail({ id: saved.id });
    expect(row.pushCountDay).toBe(10);
    expect(row.pushCount).toBe(10);
  });

  it('50 concurrent sends against a monthly cap of 7 allow exactly 7, and the next day still counts the month', async () => {
    const repo = ds.getRepository(RelayDevice);
    service = new RelayLimitsService(repo, settings(0, 7));
    const saved = await repo.save(
      repo.create({
        ...makeDevice({
          id: undefined,
          attestKeyId: 'k2',
          credentialHash: 'h2',
        }),
      }),
    );
    const results = await Promise.all(
      Array.from({ length: 50 }, () => service.consume(saved, null, NOW)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
    expect(results.find((r) => !r.allowed)).toMatchObject({ scope: 'monthly' });
    const nextDay = new Date('2026-12-09T01:00:00Z');
    expect(await service.consume(saved, null, nextDay)).toMatchObject({
      allowed: false,
      scope: 'monthly',
    });
    const row = await repo.findOneByOrFail({ id: saved.id });
    expect(row.pushCountDay).toBe(7);
  });

  it('rolls the window over atomically on a new day and month', async () => {
    const repo = ds.getRepository(RelayDevice);
    service = new RelayLimitsService(repo, settings(3, 100));
    const saved = await repo.save(
      repo.create({
        ...makeDevice({
          id: undefined,
          attestKeyId: 'k3',
          credentialHash: 'h3',
        }),
      }),
    );
    for (let i = 0; i < 3; i++) await service.consume(saved, null, NOW);
    expect((await service.consume(saved, null, NOW)).allowed).toBe(false);
    expect(
      (await service.consume(saved, null, new Date('2026-12-09T00:00:05Z')))
        .allowed,
    ).toBe(true);
    const row = await repo.findOneByOrFail({ id: saved.id });
    expect(row.pushCountDay).toBe(1);
    expect(row.pushCountMonth).toBe(4);
  });
});
