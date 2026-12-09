import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { databaseConfig } from '../config/database.config';
import { Notification } from '../entities/notification.entity';
import {
  ensureNotificationsPageIndex,
  NOTIFICATIONS_PAGE_INDEX_NAME,
} from './notifications-page-index';
import { NotificationsService } from './notifications.service';

/**
 * Proves the keyset page on a real Postgres. Opt in with
 * NOTIFICATIONS_TEST_PG_URL=postgres://user:pass@host:port/db (a THROWAWAY
 * database: the full schema is created by synchronize and dropped afterwards;
 * the role must be superuser so foreign keys can be bypassed). Skipped
 * otherwise, and not run by CI. Also run it with TZ=America/New_York to prove
 * the cursor round-trip is time-zone independent.
 */
const url = process.env.NOTIFICATIONS_TEST_PG_URL;
const suite = url ? describe : describe.skip;
if (!url) {
  process.stderr.write(
    'notifications-page.pg.spec skipped: NOTIFICATIONS_TEST_PG_URL is not set (needs a throwaway Postgres)\n',
  );
}

suite('notificationsPage keyset (Postgres)', () => {
  let ds: DataSource;
  let service: NotificationsService;
  const deviceId = randomUUID();
  const otherDeviceId = randomUUID();

  // Ids are chosen so that ordering by id within one millisecond is visible.
  const id = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  // createdAt is written the way the app writes it: a JS Date through node-pg
  // (Node's local zone into a timestamp WITHOUT time zone), plus extra
  // microseconds that a JS Date cannot carry.
  const at = (iso: string, extraMicros = 0) => ({ iso, extraMicros });
  const insert = (
    rowId: string,
    device: string,
    when: { iso: string; extraMicros: number },
  ) =>
    ds.query(
      `INSERT INTO "notifications" ("id", "messageId", "userId", "userDeviceId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::timestamp + ($6 || ' microseconds')::interval, now())`,
      [
        rowId,
        randomUUID(),
        randomUUID(),
        device,
        new Date(when.iso),
        String(when.extraMicros),
      ],
    );

  const walk = async (limit: number, first: object = {}) => {
    const seen: string[] = [];
    let after: { createdAt: Date; id: string } | undefined;
    let pages = 0;
    for (;;) {
      const page = await service.findPageByUserDeviceToken('u', 't', {
        ...(after ? { after } : first),
        limit,
      });
      seen.push(...page.items.map((i) => i.id));
      pages++;
      if (!page.hasMore) break;
      after = page.nextCursor!;
      if (pages > 50) throw new Error('walk does not terminate');
    }
    return seen;
  };

  beforeAll(async () => {
    ds = new DataSource({
      ...(databaseConfig as any),
      type: 'postgres',
      url,
      host: undefined,
      synchronize: true,
      dropSchema: true,
      migrationsRun: false,
    });
    await ds.initialize();
    await ds.query('SET session_replication_role = replica');
    await ds.query(`ALTER TABLE "notifications" DISABLE TRIGGER ALL`);
    await ensureNotificationsPageIndex(ds);

    service = Object.create(NotificationsService.prototype);
    Object.assign(service, {
      logger: { error: () => undefined },
      notificationsRepository: ds.getRepository(Notification),
      usersService: {
        findDeviceByUserToken: async () => ({ id: deviceId }),
      },
      urlBuilderService: { processNotifications: (rows: unknown[]) => rows },
    });
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.dropDatabase();
    }
    await ds?.destroy();
  });

  beforeEach(async () => {
    await ds.query('DELETE FROM "notifications"');
  });

  it('pages rows that share one millisecond and sub-millisecond digits without repeats or skips', async () => {
    // Three rows in the same ms (.123, differing micros and ids), one with
    // sub-ms digits at the page boundary, then later rows.
    await insert(id(3), deviceId, at('2026-01-01T00:00:00.123Z', 900));
    await insert(id(1), deviceId, at('2026-01-01T00:00:00.123Z', 0));
    await insert(id(2), deviceId, at('2026-01-01T00:00:00.123Z', 456));
    await insert(id(4), deviceId, at('2026-01-01T00:00:00.124Z', 0));
    await insert(id(5), deviceId, at('2026-01-01T00:00:01.000Z', 0));
    await insert(id(99), otherDeviceId, at('2026-01-01T00:00:00.123Z', 500));

    for (const limit of [1, 2, 3, 4, 10]) {
      expect(await walk(limit)).toEqual([id(1), id(2), id(3), id(4), id(5)]);
    }
  });

  it('never returns another device rows', async () => {
    await insert(id(1), deviceId, at('2026-01-01T00:00:00.000Z', 0));
    await insert(id(2), otherDeviceId, at('2026-01-01T00:00:00.000Z', 0));
    expect(await walk(10)).toEqual([id(1)]);
  });

  it('cursor is exclusive: the boundary row is not returned again', async () => {
    await insert(id(1), deviceId, at('2026-01-01T00:00:00.123Z', 456));
    await insert(id(2), deviceId, at('2026-01-01T00:00:00.124Z', 0));
    const first = await service.findPageByUserDeviceToken('u', 't', {
      limit: 1,
    });
    expect(first.items.map((i) => i.id)).toEqual([id(1)]);
    const second = await service.findPageByUserDeviceToken('u', 't', {
      after: first.nextCursor!,
      limit: 1,
    });
    expect(second.items.map((i) => i.id)).toEqual([id(2)]);
    expect(second.hasMore).toBe(false);
  });

  it('createdAfter is exclusive at millisecond precision', async () => {
    await insert(id(1), deviceId, at('2026-01-01T00:00:00.123Z', 456));
    await insert(id(2), deviceId, at('2026-01-01T00:00:00.124Z', 0));
    const page = await service.findPageByUserDeviceToken('u', 't', {
      createdAfter: new Date('2026-01-01T00:00:00.123Z'),
    });
    expect(page.items.map((i) => i.id)).toEqual([id(2)]);
  });

  it('the page query is served by the expression index', async () => {
    await ds.query('SET enable_seqscan = off');
    const plan: Array<Record<string, string>> = await ds.query(
      `EXPLAIN SELECT 1 FROM "notifications" WHERE "userDeviceId" = $1 ORDER BY date_trunc('milliseconds', "createdAt"), "id" LIMIT 10`,
      [deviceId],
    );
    await ds.query('SET enable_seqscan = on');
    expect(JSON.stringify(plan)).toContain(NOTIFICATIONS_PAGE_INDEX_NAME);
  });

  it('ensure is idempotent and rebuilds an invalid index', async () => {
    expect(await ensureNotificationsPageIndex(ds)).toBe('present');
    await ds.query(
      `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"${NOTIFICATIONS_PAGE_INDEX_NAME}"'::regclass`,
    );
    expect(await ensureNotificationsPageIndex(ds)).toBe('rebuilt');
    expect(await ensureNotificationsPageIndex(ds)).toBe('present');
  });
});
