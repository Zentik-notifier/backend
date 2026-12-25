import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRelayLiveActivities1771000000000 implements MigrationInterface {
  name = 'AddRelayLiveActivities1771000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "relay_devices" ADD COLUMN IF NOT EXISTS "liveActivityStartToken" text`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "relay_live_activities" (
        "deviceId" uuid NOT NULL,
        "activityId" character varying(43) NOT NULL,
        "token" text,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "expiresAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "PK_relay_live_activities" PRIMARY KEY ("deviceId", "activityId"),
        CONSTRAINT "FK_relay_live_activities_deviceId" FOREIGN KEY ("deviceId")
          REFERENCES "relay_devices" ("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_relay_live_activities_expiresAt" ON "relay_live_activities" ("expiresAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "relay_live_activities"`);
    await queryRunner.query(
      `ALTER TABLE "relay_devices" DROP COLUMN IF EXISTS "liveActivityStartToken"`,
    );
  }
}
