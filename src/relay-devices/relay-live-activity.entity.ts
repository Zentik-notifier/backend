import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { RelayDevice } from './relay-device.entity';

/**
 * One Live Activity a hub started on a phone (planning#1596). The row is made when the start is
 * sent, and the phone fills `token` in when the system hands it the activity's own update token.
 * It holds nothing about what the activity shows: its id is a hash of a sealed text.
 */
@Entity('relay_live_activities')
export class RelayLiveActivity {
  @PrimaryColumn({ type: 'uuid' })
  deviceId: string;

  /** `liveActivityIdOf` of the start payload; both ends compute it, so no id travels in clear. */
  @PrimaryColumn({ type: 'varchar', length: 43 })
  activityId: string;

  /** The APNs update token. Null = started, and the phone has not reported it yet. */
  @Column({ type: 'text', nullable: true })
  token: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** iOS removes an activity after 12 hours at the latest; the token is useless from then on. */
  @Index('IDX_relay_live_activities_expiresAt')
  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @ManyToOne(() => RelayDevice, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'deviceId',
    foreignKeyConstraintName: 'FK_relay_live_activities_deviceId',
  })
  device?: RelayDevice;
}
