import { MigrationInterface, QueryRunner } from 'typeorm';
import { NOTIFICATIONS_PAGE_INDEX_NAME } from '../../src/notifications/notifications-page-index';

/**
 * Marker migration. The app runs migrations in TypeORM's "all" transaction
 * mode, where CREATE INDEX CONCURRENTLY is impossible, and a plain CREATE
 * INDEX would lock writes on a large notifications table. The index is built
 * by NotificationsPageIndexService at boot, after migrations, in every mode.
 * Here we only clear an INVALID leftover (fast), so the boot ensure rebuilds it.
 */
export class AddNotificationsDeviceCursorIndex1770500000000
  implements MigrationInterface
{
  name = 'AddNotificationsDeviceCursorIndex1770500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const rows: Array<{ valid: boolean }> = await queryRunner.query(
      `SELECT i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`,
      [NOTIFICATIONS_PAGE_INDEX_NAME],
    );
    if (rows.length > 0 && !rows[0].valid) {
      await queryRunner.query(
        `DROP INDEX IF EXISTS "${NOTIFICATIONS_PAGE_INDEX_NAME}"`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "${NOTIFICATIONS_PAGE_INDEX_NAME}"`,
    );
  }
}
