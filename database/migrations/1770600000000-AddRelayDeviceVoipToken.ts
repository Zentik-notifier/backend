import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRelayDeviceVoipToken1770600000000 implements MigrationInterface {
  name = 'AddRelayDeviceVoipToken1770600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" ADD COLUMN IF NOT EXISTS "voipToken" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" DROP COLUMN IF EXISTS "voipToken"`,
    );
  }
}
