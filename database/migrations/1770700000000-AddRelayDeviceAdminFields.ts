import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRelayDeviceAdminFields1770700000000
  implements MigrationInterface
{
  name = 'AddRelayDeviceAdminFields1770700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices"
         ADD COLUMN IF NOT EXISTS "appVersion" character varying(60),
         ADD COLUMN IF NOT EXISTS "tokenKind" character varying(8) NOT NULL DEFAULT 'apns',
         ADD COLUMN IF NOT EXISTS "lastFailureAt" timestamptz,
         ADD COLUMN IF NOT EXISTS "lastFailureReason" character varying(64)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices"
         DROP COLUMN IF EXISTS "lastFailureReason",
         DROP COLUMN IF EXISTS "lastFailureAt",
         DROP COLUMN IF EXISTS "tokenKind",
         DROP COLUMN IF EXISTS "appVersion"`,
    );
  }
}
