import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRelayDeviceWalkieTokens1770800000000
  implements MigrationInterface
{
  name = 'AddRelayDeviceWalkieTokens1770800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" ADD COLUMN IF NOT EXISTS "pushToTalkToken" text`,
    );
    await queryRunner.query(
      `ALTER TABLE "relay_devices" ADD COLUMN IF NOT EXISTS "watchVoipToken" text`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" DROP COLUMN IF EXISTS "watchVoipToken"`,
    );
    await queryRunner.query(
      `ALTER TABLE "relay_devices" DROP COLUMN IF EXISTS "pushToTalkToken"`,
    );
  }
}
