/**
 * The keyset page orders and compares on createdAt truncated to milliseconds
 * (cursors travel as JS Dates). The query, the migration and the boot-time
 * ensure must all use this one expression, or the index stops serving the query.
 * "createdAt" is timestamp WITHOUT time zone, so date_trunc is immutable.
 */
export const NOTIFICATIONS_PAGE_INDEX_NAME =
  'IDX_notifications_device_created_id';

export function createdAtMsExpr(column: string): string {
  return `date_trunc('milliseconds', ${column})`;
}

export const NOTIFICATIONS_PAGE_INDEX_COLUMNS_SQL = `("userDeviceId", ${createdAtMsExpr('"createdAt"')}, "id")`;

export const CREATE_NOTIFICATIONS_PAGE_INDEX_SQL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${NOTIFICATIONS_PAGE_INDEX_NAME}" ON "notifications" ${NOTIFICATIONS_PAGE_INDEX_COLUMNS_SQL}`;

export const DROP_NOTIFICATIONS_PAGE_INDEX_SQL = `DROP INDEX CONCURRENTLY IF EXISTS "${NOTIFICATIONS_PAGE_INDEX_NAME}"`;

const INDEX_STATE_SQL = `SELECT i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`;

export interface QueryRunnerLike {
  query(sql: string, params?: unknown[]): Promise<any>;
}

/**
 * Creates the index CONCURRENTLY when missing; drops and recreates it when a
 * failed earlier build left it INVALID. Must run outside a transaction.
 * Returns what it did.
 */
export async function ensureNotificationsPageIndex(
  runner: QueryRunnerLike,
): Promise<'present' | 'created' | 'rebuilt'> {
  const rows: Array<{ valid: boolean }> = await runner.query(INDEX_STATE_SQL, [
    NOTIFICATIONS_PAGE_INDEX_NAME,
  ]);
  if (rows.length > 0 && rows[0].valid) {
    return 'present';
  }
  if (rows.length > 0) {
    await runner.query(DROP_NOTIFICATIONS_PAGE_INDEX_SQL);
  }
  await runner.query(CREATE_NOTIFICATIONS_PAGE_INDEX_SQL);
  return rows.length > 0 ? 'rebuilt' : 'created';
}
