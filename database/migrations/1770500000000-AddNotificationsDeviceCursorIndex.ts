import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  DROP_NOTIFICATIONS_PAGE_INDEX_SQL,
  ensureNotificationsPageIndex,
} from '../../src/notifications/notifications-page-index';

export class AddNotificationsDeviceCursorIndex1770500000000
  implements MigrationInterface
{
  name = 'AddNotificationsDeviceCursorIndex1770500000000';

  // CREATE INDEX CONCURRENTLY cannot run inside a transaction, and it avoids
  // locking writes on a large notifications table.
  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Drops an INVALID leftover from an interrupted build, then creates.
    await ensureNotificationsPageIndex(queryRunner);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(DROP_NOTIFICATIONS_PAGE_INDEX_SQL);
  }
}
