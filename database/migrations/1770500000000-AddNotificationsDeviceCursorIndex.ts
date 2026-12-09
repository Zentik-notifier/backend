import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNotificationsDeviceCursorIndex1770500000000
  implements MigrationInterface
{
  name = 'AddNotificationsDeviceCursorIndex1770500000000';

  // "createdAt" is timestamp WITHOUT time zone, so date_trunc is immutable.
  // The expression must match CREATED_AT_MS_SQL in notifications.service.ts.
  // The entity cannot declare it, so it is not an @Index there.
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_notifications_device_created_id" ON "notifications" ("userDeviceId", date_trunc('milliseconds', "createdAt"), "id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_notifications_device_created_id"`,
    );
  }
}
