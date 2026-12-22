import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRelayDeviceWidgetToken1770900000000
  implements MigrationInterface
{
  name = 'AddRelayDeviceWidgetToken1770900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" ADD COLUMN IF NOT EXISTS "widgetToken" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" DROP COLUMN IF EXISTS "widgetToken"`,
    );
  }
}
