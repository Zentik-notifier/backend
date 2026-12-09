import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNotificationsDeviceCursorIndex1770500000000
  implements MigrationInterface
{
  name = 'AddNotificationsDeviceCursorIndex1770500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_notifications_device_created_id" ON "notifications" ("userDeviceId", "createdAt", "id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_notifications_device_created_id"`,
    );
  }
}
