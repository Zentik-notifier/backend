import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPushAllowedAppIdsAndDeviceAppId1770300000000
  implements MigrationInterface
{
  name = 'AddPushAllowedAppIdsAndDeviceAppId1770300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type t
                     JOIN pg_enum e ON t.oid = e.enumtypid
                     WHERE t.typname = 'server_setting_type_enum'
                       AND e.enumlabel = 'PushAllowedAppIds') THEN
        ALTER TYPE server_setting_type_enum ADD VALUE 'PushAllowedAppIds';
      END IF;
    END $$;`);

    await queryRunner.query(
      `ALTER TABLE "user_devices" ADD COLUMN IF NOT EXISTS "appId" character varying`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_devices" DROP COLUMN IF EXISTS "appId"`,
    );
    // No safe down migration for removing enum values
  }
}
