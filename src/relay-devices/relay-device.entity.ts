import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { RelayDeviceStatus, RelayTokenKind } from './relay-devices.constants';

/**
 * A phone registered at the relay through App Attest. The send credential is
 * stored only as a SHA-256 hash; the APNs token and topic are fixed here, so a
 * leaked credential reaches exactly this one phone.
 */
@Entity('relay_devices')
export class RelayDevice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 16 })
  platform: string;

  @Column({ type: 'varchar', length: 255 })
  appId: string;

  @Column({ type: 'varchar', length: 16, default: 'production' })
  environment: string;

  @Column({ type: 'text' })
  apnsToken: string;

  /** PushKit (VoIP) token; differs from `apnsToken`. Null = no call pushes. */
  @Column({ type: 'text', nullable: true })
  voipToken: string | null;

  /** PTChannel ephemeral push token. Null = no push-to-talk wakes. */
  @Column({ type: 'text', nullable: true })
  pushToTalkToken: string | null;

  /** The Watch app's own PushKit token. Null = no watch wakes. */
  @Column({ type: 'text', nullable: true })
  watchVoipToken: string | null;

  /** WidgetKit push token. Null = no widget reloads. */
  @Column({ type: 'text', nullable: true })
  widgetToken: string | null;

  /** ActivityKit push-to-start token. Null = no Live Activity can be started. */
  @Column({ type: 'text', nullable: true })
  liveActivityStartToken: string | null;

  @Index('UQ_relay_devices_attestKeyId', { unique: true })
  @Column({ type: 'varchar', length: 128 })
  attestKeyId: string;

  @Column({ type: 'text' })
  attestPublicKey: string;

  @Column({ type: 'integer', default: 0 })
  attestCounter: number;

  @Column({ type: 'bytea', nullable: true })
  attestReceipt: Buffer | null;

  @Index('UQ_relay_devices_credentialHash', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  credentialHash: string;

  @Column({ type: 'varchar', length: 16 })
  credentialPrefix: string;

  /** Opaque id chosen by the hub; groups the devices of one hub. */
  @Index('IDX_relay_devices_hubId')
  @Column({ type: 'varchar', length: 128, nullable: true })
  hubId: string | null;

  @Index('IDX_relay_devices_status')
  @Column({ type: 'varchar', length: 16, default: 'active' })
  status: RelayDeviceStatus;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  lastSeenAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastPushAt: Date | null;

  @Column({ type: 'integer', default: 0 })
  pushCount: number;

  @Column({ type: 'integer', default: 0 })
  pushCountDay: number;

  @Column({ type: 'timestamptz', nullable: true })
  pushDayStart: Date | null;

  @Column({ type: 'integer', default: 0 })
  pushCountMonth: number;

  @Column({ type: 'timestamptz', nullable: true })
  pushMonthStart: Date | null;

  @Column({ type: 'integer', default: 0 })
  failedCount: number;

  /** Last failed or refused push; kept across later successes (history). */
  @Column({ type: 'timestamptz', nullable: true })
  lastFailureAt: Date | null;

  /** APNs reason code (BadDeviceToken, ...) or `rate-limited`. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  lastFailureReason: string | null;

  /** Client app version as reported by the app; informational, unsigned. */
  @Column({ type: 'varchar', length: 60, nullable: true })
  appVersion: string | null;

  /** Which push service `apnsToken` belongs to; only `apns` sends today. */
  @Column({ type: 'varchar', length: 8, default: 'apns' })
  tokenKind: RelayTokenKind;

  /** Per-device overrides of the RateLimitRelay* settings; null = inherit. */
  @Column({ type: 'integer', nullable: true })
  limitBurst: number | null;

  @Column({ type: 'integer', nullable: true })
  limitDaily: number | null;

  @Column({ type: 'integer', nullable: true })
  limitMonthly: number | null;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  revokedReason: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  createdIpHash: string | null;
}
