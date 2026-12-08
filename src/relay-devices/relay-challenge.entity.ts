import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** A single-use App Attest challenge. The value itself is the primary key. */
@Entity('relay_challenges')
export class RelayChallenge {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Index('IDX_relay_challenges_expiresAt')
  @Column({ type: 'timestamp' })
  expiresAt: Date;

  @Column({ type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  createdAt: Date;
}
