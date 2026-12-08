import { MigrationInterface, QueryRunner } from 'typeorm';

const SETTING_VALUES = [
  'RelayDevicesEnabled',
  'RateLimitRelayBurst',
  'RateLimitRelayDaily',
  'RateLimitRelayMonthly',
];

const EVENT_VALUES = [
  'RELAY_DEVICE_REGISTERED',
  'RELAY_DEVICE_UPDATED',
  'RELAY_DEVICE_REVOKED',
  'RELAY_DEVICE_GONE',
];

export class AddRelayDevices1770400000000 implements MigrationInterface {
  name = 'AddRelayDevices1770400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const value of SETTING_VALUES) {
      await queryRunner.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type t
                       JOIN pg_enum e ON t.oid = e.enumtypid
                       WHERE t.typname = 'server_setting_type_enum'
                         AND e.enumlabel = '${value}') THEN
          ALTER TYPE server_setting_type_enum ADD VALUE '${value}';
        END IF;
      END $$;`);
    }

    for (const value of EVENT_VALUES) {
      await queryRunner.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_type t
                       JOIN pg_enum e ON t.oid = e.enumtypid
                       WHERE t.typname = 'events_type_enum'
                         AND e.enumlabel = '${value}') THEN
          ALTER TYPE public."events_type_enum" ADD VALUE '${value}';
        END IF;
      END $$;`);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "relay_devices" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "platform" character varying(16) NOT NULL,
        "appId" character varying(255) NOT NULL,
        "environment" character varying(16) NOT NULL DEFAULT 'production',
        "apnsToken" text NOT NULL,
        "attestKeyId" character varying(128) NOT NULL,
        "attestPublicKey" text NOT NULL,
        "attestCounter" integer NOT NULL DEFAULT 0,
        "attestReceipt" bytea,
        "credentialHash" character varying(64) NOT NULL,
        "credentialPrefix" character varying(16) NOT NULL,
        "hubId" character varying(128),
        "status" character varying(16) NOT NULL DEFAULT 'active',
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "lastSeenAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "lastPushAt" TIMESTAMPTZ,
        "pushCount" integer NOT NULL DEFAULT 0,
        "pushCountDay" integer NOT NULL DEFAULT 0,
        "pushDayStart" TIMESTAMPTZ,
        "pushCountMonth" integer NOT NULL DEFAULT 0,
        "pushMonthStart" TIMESTAMPTZ,
        "failedCount" integer NOT NULL DEFAULT 0,
        "limitBurst" integer,
        "limitDaily" integer,
        "limitMonthly" integer,
        "revokedAt" TIMESTAMPTZ,
        "revokedReason" character varying(32),
        "createdIpHash" character varying(64),
        CONSTRAINT "PK_relay_devices_id" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_relay_devices_attestKeyId" ON "relay_devices" ("attestKeyId")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_relay_devices_credentialHash" ON "relay_devices" ("credentialHash")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_relay_devices_hubId" ON "relay_devices" ("hubId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_relay_devices_status" ON "relay_devices" ("status")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "relay_challenges" (
        "id" character varying(64) NOT NULL,
        "expiresAt" TIMESTAMPTZ NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PK_relay_challenges_id" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_relay_challenges_expiresAt" ON "relay_challenges" ("expiresAt")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "relay_hubs" (
        "hubId" character varying(128) NOT NULL,
        "blocked" boolean NOT NULL DEFAULT false,
        "limitBurst" integer,
        "limitDaily" integer,
        "limitMonthly" integer,
        "note" text,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_relay_hubs_hubId" PRIMARY KEY ("hubId")
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "relay_hubs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "relay_challenges"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "relay_devices"`);
    // No safe down migration for removing enum values
  }
}
