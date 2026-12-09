import {
  ensureNotificationsPageIndex,
  NOTIFICATIONS_PAGE_INDEX_NAME,
} from './notifications-page-index';
import { NotificationsPageIndexService } from './notifications-page-index.service';

describe('ensureNotificationsPageIndex', () => {
  const runner = (rows: Array<{ valid: boolean }>) => ({
    query: jest.fn().mockResolvedValueOnce(rows).mockResolvedValue([]),
  });

  it('creates the index CONCURRENTLY with the ms expression when missing', async () => {
    const r = runner([]);
    expect(await ensureNotificationsPageIndex(r)).toBe('created');
    const sql = r.query.mock.calls[1][0];
    expect(sql).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS');
    expect(sql).toContain(`date_trunc('milliseconds', "createdAt")`);
    expect(sql).toContain(NOTIFICATIONS_PAGE_INDEX_NAME);
  });

  it('does nothing when the index is valid', async () => {
    const r = runner([{ valid: true }]);
    expect(await ensureNotificationsPageIndex(r)).toBe('present');
    expect(r.query).toHaveBeenCalledTimes(1);
  });

  it('drops an INVALID leftover concurrently before recreating', async () => {
    const r = runner([{ valid: false }]);
    expect(await ensureNotificationsPageIndex(r)).toBe('rebuilt');
    expect(r.query.mock.calls[1][0]).toContain('DROP INDEX CONCURRENTLY');
    expect(r.query.mock.calls[2][0]).toContain('CREATE INDEX CONCURRENTLY');
  });
});

describe('NotificationsPageIndexService', () => {
  it('does not block or throw at boot, and skips non-postgres', () => {
    const ds: any = { options: { type: 'sqlite' }, query: jest.fn() };
    new NotificationsPageIndexService(ds).onModuleInit();
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('logs instead of throwing when the ensure fails', async () => {
    const ds: any = {
      options: { type: 'postgres' },
      query: jest.fn().mockRejectedValue(new Error('nope')),
    };
    await expect(
      new NotificationsPageIndexService(ds).ensure(),
    ).resolves.toBeUndefined();
  });
});
