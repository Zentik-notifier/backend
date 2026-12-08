import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Admin-managed policy for one anonymous hub id: a block switch and optional
 * limit overrides applied to every device of that hub (a device override wins).
 */
@Entity('relay_hubs')
export class RelayHub {
  @PrimaryColumn({ type: 'varchar', length: 128 })
  hubId: string;

  @Column({ type: 'boolean', default: false })
  blocked: boolean;

  @Column({ type: 'integer', nullable: true })
  limitBurst: number | null;

  @Column({ type: 'integer', nullable: true })
  limitDaily: number | null;

  @Column({ type: 'integer', nullable: true })
  limitMonthly: number | null;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
