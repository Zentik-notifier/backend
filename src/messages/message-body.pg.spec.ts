import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { databaseConfig } from '../config/database.config';
import { Message } from '../entities/message.entity';

/**
 * Proves that a 4000-character body is stored whole on a real Postgres. Opt in
 * with MESSAGES_TEST_PG_URL=postgres://user:pass@host:port/db (a THROWAWAY
 * database: the full schema is created by synchronize and dropped afterwards;
 * the role must be superuser so foreign keys can be bypassed). Skipped
 * otherwise, and not run by CI.
 */
const url = process.env.MESSAGES_TEST_PG_URL;
const suite = url ? describe : describe.skip;
if (!url) {
  process.stderr.write(
    'message-body.pg.spec skipped: MESSAGES_TEST_PG_URL is not set (needs a throwaway Postgres)\n',
  );
}

suite('message body (Postgres)', () => {
  let ds: DataSource;

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url,
      entities: (databaseConfig as { entities: [] }).entities,
      synchronize: true,
      dropSchema: true,
      extra: { max: 1 },
    });
    await ds.initialize();
    await ds.query('SET session_replication_role = replica');
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.dropDatabase();
      await ds.destroy();
    }
  });

  it('stores and returns 4000 three-byte characters', async () => {
    const id = randomUUID();
    const body = '日'.repeat(4000);
    await ds.query(
      `INSERT INTO "messages" ("id", "title", "body", "bucketId", "deliveryType")
       VALUES ($1, 't', $2, $3, 'NORMAL')`,
      [id, body, randomUUID()],
    );
    const stored = await ds.getRepository(Message).findOneByOrFail({ id });
    expect(stored.body).toBe(body);
  });
});
