import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { LessThan, Repository } from 'typeorm';
import {
  RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE,
  RELAY_LIVE_ACTIVITY_PENDING_RETRY_S,
  RELAY_LIVE_ACTIVITY_TTL_MS,
} from './relay-devices.constants';
import { RelayLiveActivity } from './relay-live-activity.entity';

/** What the relay knows of an activity a hub wants to update. */
export type RelayLiveActivityLookup =
  | { kind: 'ready'; token: string }
  /** Started, but the phone has not reported its update token yet: ask again after so many seconds. */
  | { kind: 'pending'; retryAfter: number }
  /** Never started here, ended, dismissed on the phone, or past its 12 hours. */
  | { kind: 'unknown' };

/**
 * The id of an activity: SHA-256 (base64url) of the sealed text in its static attributes. The phone
 * reads the same text from the activity and computes the same id, so nothing readable is added to
 * the payload to match the two.
 */
export function liveActivityIdOf(sealedAttributes: string): string {
  return createHash('sha256').update(sealedAttributes).digest('base64url');
}

@Injectable()
export class RelayLiveActivitiesService {
  constructor(
    @InjectRepository(RelayLiveActivity)
    private readonly activities: Repository<RelayLiveActivity>,
  ) {}

  /**
   * Notes a start BEFORE it is sent: the phone may answer with the token at once. False when the
   * activity is already known: a repeated start leaves its row, and the running token in it, alone.
   */
  async open(
    deviceId: string,
    activityId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const known = await this.lookup(deviceId, activityId, now);
    if (known.kind !== 'unknown') return false;
    await this.makeRoom(deviceId, activityId, now);
    await this.activities.save(
      this.activities.create({
        deviceId,
        activityId,
        token: null,
        expiresAt: new Date(now.getTime() + RELAY_LIVE_ACTIVITY_TTL_MS),
      }),
    );
    return true;
  }

  /** A repeated start was sent: what it opened lives its own 12 hours. */
  async renew(
    deviceId: string,
    activityId: string,
    now: Date = new Date(),
  ): Promise<void> {
    await this.activities.update(
      { deviceId, activityId },
      { expiresAt: new Date(now.getTime() + RELAY_LIVE_ACTIVITY_TTL_MS) },
    );
  }

  /** The phone reports an activity's update token, the first one or a rotated one. */
  async setToken(
    deviceId: string,
    activityId: string,
    token: string,
    now: Date = new Date(),
  ): Promise<void> {
    const known = await this.activities.update(
      { deviceId, activityId },
      { token },
    );
    if ((known.affected ?? 0) > 0) return;
    // Not started through this table (a lost row): the token is still the phone's own word.
    await this.makeRoom(deviceId, activityId, now);
    await this.activities.save(
      this.activities.create({
        deviceId,
        activityId,
        token,
        expiresAt: new Date(now.getTime() + RELAY_LIVE_ACTIVITY_TTL_MS),
      }),
    );
  }

  async lookup(
    deviceId: string,
    activityId: string,
    now: Date = new Date(),
  ): Promise<RelayLiveActivityLookup> {
    const row = await this.activities.findOne({
      where: { deviceId, activityId },
    });
    if (!row || row.expiresAt <= now) return { kind: 'unknown' };
    if (row.token) return { kind: 'ready', token: row.token };
    const startedAt = row.expiresAt.getTime() - RELAY_LIVE_ACTIVITY_TTL_MS;
    const { min, max } = RELAY_LIVE_ACTIVITY_PENDING_RETRY_S;
    const pendingFor = Math.ceil((now.getTime() - startedAt) / 1000);
    return {
      kind: 'pending',
      retryAfter: Math.min(max, Math.max(min, pendingFor)),
    };
  }

  async drop(deviceId: string, activityId: string): Promise<void> {
    await this.activities.delete({ deviceId, activityId });
  }

  async dropAll(deviceId: string): Promise<void> {
    await this.activities.delete({ deviceId });
  }

  async deleteExpired(now: Date = new Date()): Promise<number> {
    const res = await this.activities.delete({ expiresAt: LessThan(now) });
    return res.affected ?? 0;
  }

  /** Keeps the rows of one device bounded: the oldest go first. */
  private async makeRoom(
    deviceId: string,
    activityId: string,
    now: Date,
  ): Promise<void> {
    const rows = await this.activities.find({ where: { deviceId } });
    const others = rows
      .filter((row) => row.activityId !== activityId)
      .sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime());
    const surplus = others.filter(
      (row, index) =>
        row.expiresAt <= now || index >= RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE - 1,
    );
    for (const row of surplus) await this.drop(deviceId, row.activityId);
  }
}
