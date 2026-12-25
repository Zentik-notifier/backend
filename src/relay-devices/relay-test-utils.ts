import { FindOperator } from 'typeorm';
import { RelayChallenge } from './relay-challenge.entity';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';
import { RelayLiveActivitiesService } from './relay-live-activities.service';
import { RelayLiveActivity } from './relay-live-activity.entity';

type Row = Record<string, any>;

/** Minimal in-memory stand-in for a TypeORM repository (specs only). */
export class FakeRepo<T extends Row> {
  rows: T[] = [];
  private seq = 0;

  constructor(private readonly keys: string[] = ['id']) {}

  create(data: Partial<T>): T {
    return { ...data } as T;
  }

  async save(entity: T): Promise<T> {
    const key = this.keys[0];
    if (!entity[key]) {
      (entity as Row)[key] =
        `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`;
    }
    const at = this.rows.findIndex((r) =>
      this.keys.every((k) => r[k] === entity[k]),
    );
    if (at >= 0) this.rows[at] = entity;
    else this.rows.push(entity);
    return entity;
  }

  private matches(row: T, where: Row): boolean {
    return Object.entries(where).every(([k, v]) =>
      v instanceof FindOperator ? this.operator(row[k], v) : row[k] === v,
    );
  }

  /** The three operators the relay code uses; SQL semantics for NULL. */
  private operator(actual: unknown, op: FindOperator<unknown>): boolean {
    switch (op.type) {
      case 'isNull':
        return actual === null || actual === undefined;
      case 'in':
        return (op.value as unknown[]).includes(actual);
      case 'lessThan':
        return (
          actual !== null &&
          actual !== undefined &&
          (actual as Date) < (op.value as Date)
        );
      default:
        throw new Error(`FakeRepo: operator ${op.type} is not emulated`);
    }
  }

  async findOne(opts: { where: Row }): Promise<T | null> {
    return this.rows.find((r) => this.matches(r, opts.where)) ?? null;
  }

  async update(
    criteria: string | Row,
    patch: Row,
  ): Promise<{ affected: number }> {
    const where =
      typeof criteria === 'string' ? { [this.keys[0]]: criteria } : criteria;
    let affected = 0;
    for (const row of this.rows) {
      if (this.matches(row, where)) {
        Object.assign(row, patch);
        affected++;
      }
    }
    return { affected };
  }

  /**
   * Emulates INCREMENT_UNDER_CAP_SQL for unit specs; the real statement is
   * proven on Postgres in relay-limits.pg.spec.ts.
   */
  async query(_sql: string, p: any[]): Promise<any> {
    const [id, dayStart, monthStart, now, daily, monthly] = p;
    const row = this.rows.find((r) => r[this.keys[0]] === id) as any;
    if (!row) return [[], 0];
    const day =
      row.pushDayStart && row.pushDayStart >= dayStart ? row.pushCountDay : 0;
    const month =
      row.pushMonthStart && row.pushMonthStart >= monthStart
        ? row.pushCountMonth
        : 0;
    if ((daily !== 0 && day >= daily) || (monthly !== 0 && month >= monthly)) {
      return [[], 0];
    }
    Object.assign(row, {
      pushCount: row.pushCount + 1,
      pushCountDay: day + 1,
      pushDayStart: dayStart,
      pushCountMonth: month + 1,
      pushMonthStart: monthStart,
      lastPushAt: now,
    });
    return [[{ id }], 1];
  }

  async find(opts?: { where?: Row; take?: number }): Promise<T[]> {
    const rows = opts?.where
      ? this.rows.filter((r) => this.matches(r, opts.where as Row))
      : this.rows;
    return opts?.take === undefined ? rows : rows.slice(0, opts.take);
  }

  async delete(where: Row): Promise<{ affected: number }> {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !this.matches(r, where));
    return { affected: before - this.rows.length };
  }

  async count(opts: { where: Row }): Promise<number> {
    return this.rows.filter((r) => this.matches(r, opts.where)).length;
  }
}

export function makeDevice(over: Partial<RelayDevice> = {}): RelayDevice {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    platform: 'ios',
    appId: 'app.dominevo.viewer',
    environment: 'production',
    apnsToken: 'aa'.repeat(32),
    voipToken: null,
    pushToTalkToken: null,
    watchVoipToken: null,
    widgetToken: null,
    liveActivityStartToken: null,
    attestKeyId: 'key-1',
    attestPublicKey: 'PEM',
    attestCounter: 0,
    attestReceipt: null,
    credentialHash: 'hash',
    credentialPrefix: 'rdc_abcdef',
    hubId: 'hub-0000001',
    status: 'active',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    lastSeenAt: new Date('2026-12-01T00:00:00Z'),
    lastPushAt: null,
    pushCount: 0,
    pushCountDay: 0,
    pushDayStart: null,
    pushCountMonth: 0,
    pushMonthStart: null,
    failedCount: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    appVersion: null,
    tokenKind: 'apns',
    limitBurst: null,
    limitDaily: null,
    limitMonthly: null,
    revokedAt: null,
    revokedReason: null,
    createdIpHash: null,
    ...over,
  };
}

/** The real activity service over an in-memory table. */
export function makeActivities(): {
  activities: RelayLiveActivitiesService;
  activityRows: FakeRepo<RelayLiveActivity>;
} {
  const activityRows = new FakeRepo<RelayLiveActivity>([
    'deviceId',
    'activityId',
  ]);
  return {
    activities: new RelayLiveActivitiesService(activityRows as any),
    activityRows,
  };
}

export type DeviceRepo = FakeRepo<RelayDevice>;
export type HubRepo = FakeRepo<RelayHub>;
export type ChallengeRepo = FakeRepo<RelayChallenge>;
