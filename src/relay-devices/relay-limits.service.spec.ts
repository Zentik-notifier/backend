import { ServerSettingType } from '../entities/server-setting.entity';
import { RelayLimitsService } from './relay-limits.service';
import { FakeRepo, makeDevice } from './relay-test-utils';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

function build(settings: Record<string, number> = {}) {
  const devices = new FakeRepo<RelayDevice>();
  const server = {
    getNumberValue: jest.fn(
      async (t: ServerSettingType, d?: number) => settings[t] ?? d ?? null,
    ),
  };
  return {
    devices,
    service: new RelayLimitsService(devices as any, server as any),
  };
}

const NOW = new Date('2026-12-08T12:00:00Z');

describe('RelayLimitsService', () => {
  it('the walkie bucket is its own: a burst of wakes never spends the call-push budget', async () => {
    const { devices, service } = build({ RateLimitRelayBurst: 2 });
    const device = await devices.save(makeDevice());
    const limits = await service.resolveLimits(device, null);
    expect(service.consumeWalkie(device, null, limits, NOW).allowed).toBe(true);
    expect(service.consumeWalkie(device, null, limits, NOW).allowed).toBe(true);
    expect(service.consumeWalkie(device, null, limits, NOW)).toMatchObject({
      allowed: false,
      scope: 'burst',
    });
    // The doorbell's own bucket and counters are untouched.
    expect((await service.consume(device, null, NOW)).allowed).toBe(true);
    expect(devices.rows[0].pushCountDay).toBe(1);
  });

  it('the walkie bucket has its own daily cap', async () => {
    const { devices, service } = build({ RateLimitRelayDaily: 1 });
    const device = await devices.save(makeDevice());
    const limits = await service.resolveLimits(device, null);
    expect(service.consumeWalkie(device, null, limits, NOW).allowed).toBe(true);
    expect(
      service.consumeWalkie(
        device,
        null,
        limits,
        new Date(NOW.getTime() + 61_000),
      ),
    ).toMatchObject({ allowed: false, scope: 'daily' });
  });

  it('stops at the burst cap with a retryAfter', async () => {
    const { devices, service } = build({ RateLimitRelayBurst: 2 });
    const device = await devices.save(makeDevice());
    expect((await service.consume(device, null, NOW)).allowed).toBe(true);
    expect(
      (await service.consume(device, null, new Date(NOW.getTime() + 1000)))
        .allowed,
    ).toBe(true);
    const third = await service.consume(
      device,
      null,
      new Date(NOW.getTime() + 2000),
    );
    expect(third).toMatchObject({ allowed: false, scope: 'burst' });
    expect((third as any).retryAfter).toBeGreaterThan(0);
    // the window slides
    expect(
      (await service.consume(device, null, new Date(NOW.getTime() + 61_000)))
        .allowed,
    ).toBe(true);
  });

  it('stops at the daily cap and resets at the next UTC day', async () => {
    const { devices, service } = build({
      RateLimitRelayDaily: 3,
      RateLimitRelayBurst: 0,
    });
    const device = await devices.save(
      makeDevice({
        pushCountDay: 3,
        pushDayStart: new Date('2026-12-08T00:00:00Z'),
      }),
    );
    expect(await service.consume(device, null, NOW)).toMatchObject({
      allowed: false,
      scope: 'daily',
      retryAfter: 12 * 3600,
    });
    const tomorrow = new Date('2026-12-09T00:00:01Z');
    expect((await service.consume(device, null, tomorrow)).allowed).toBe(true);
    expect(devices.rows[0].pushCountDay).toBe(1);
  });

  it('stops at the monthly cap and resets next month', async () => {
    const { devices, service } = build({
      RateLimitRelayMonthly: 5,
      RateLimitRelayBurst: 0,
    });
    const device = await devices.save(
      makeDevice({
        pushCountMonth: 5,
        pushMonthStart: new Date('2026-12-01T00:00:00Z'),
      }),
    );
    expect(await service.consume(device, null, NOW)).toMatchObject({
      allowed: false,
      scope: 'monthly',
    });
    expect(
      (await service.consume(device, null, new Date('2027-01-01T00:00:05Z')))
        .allowed,
    ).toBe(true);
  });

  it('a device override beats the hub policy, which beats the server setting', async () => {
    const { devices, service } = build({ RateLimitRelayDaily: 1000 });
    const hub = {
      hubId: 'h',
      limitDaily: 50,
      limitBurst: null,
      limitMonthly: null,
    } as RelayHub;
    const plain = await devices.save(makeDevice());
    expect((await service.resolveLimits(plain, hub)).daily).toBe(50);
    const overridden = makeDevice({ limitDaily: 7 });
    expect((await service.resolveLimits(overridden, hub)).daily).toBe(7);
    expect((await service.resolveLimits(plain, null)).daily).toBe(1000);
  });

  it('0 means unlimited', async () => {
    const { devices, service } = build({
      RateLimitRelayBurst: 0,
      RateLimitRelayDaily: 0,
      RateLimitRelayMonthly: 0,
    });
    const device = await devices.save(
      makeDevice({
        pushCountDay: 99999,
        pushDayStart: NOW,
        pushCountMonth: 99999,
        pushMonthStart: NOW,
      }),
    );
    expect((await service.consume(device, null, NOW)).allowed).toBe(true);
  });

  it('counts the attempt on the device row', async () => {
    const { devices, service } = build();
    const device = await devices.save(makeDevice());
    await service.consume(device, null, NOW);
    expect(devices.rows[0]).toMatchObject({
      pushCount: 1,
      pushCountDay: 1,
      pushCountMonth: 1,
      lastPushAt: NOW,
    });
  });

  it('reports per field where each effective limit comes from', async () => {
    const { service } = build({
      RateLimitRelayBurst: 30,
      RateLimitRelayDaily: 1000,
      RateLimitRelayMonthly: 20000,
    });
    const hub = {
      hubId: 'h',
      limitDaily: 50,
      limitBurst: null,
      limitMonthly: null,
    } as RelayHub;
    const device = makeDevice({ limitBurst: 0 });
    expect(await service.resolveLimitsWithSource(device, hub)).toEqual({
      limits: { burst: 0, daily: 50, monthly: 20000 },
      source: { burst: 'device', daily: 'hub', monthly: 'global' },
    });
    const resolved = await service.resolveLimits(device, hub);
    expect(resolved).toEqual({ burst: 0, daily: 50, monthly: 20000 });
  });

  it('throttledUntil is null while allowed and the cap reset when refused', async () => {
    const { devices, service } = build({
      RateLimitRelayDaily: 3,
      RateLimitRelayBurst: 0,
    });
    const ok = await devices.save(makeDevice({ id: 'a' }));
    expect(
      service.throttledUntil(ok, await service.resolveLimits(ok, null), NOW),
    ).toBeNull();
    const capped = makeDevice({
      id: 'b',
      pushCountDay: 3,
      pushDayStart: new Date('2026-12-08T00:00:00Z'),
    });
    expect(
      service.throttledUntil(
        capped,
        await service.resolveLimits(capped, null),
        NOW,
      ),
    ).toEqual(new Date('2026-12-09T00:00:00Z'));
    // a counter from yesterday is not a cap hit today
    const stale = makeDevice({
      id: 'c',
      pushCountDay: 3,
      pushDayStart: new Date('2026-12-07T00:00:00Z'),
    });
    expect(
      service.throttledUntil(
        stale,
        await service.resolveLimits(stale, null),
        NOW,
      ),
    ).toBeNull();
    // and it did not consume anything
    expect(devices.rows.find((r) => r.id === 'a')!.pushCount).toBe(0);
  });

  it('throttledUntil honours the burst window and the monthly cap (latest wins)', async () => {
    const { devices, service } = build({
      RateLimitRelayBurst: 1,
      RateLimitRelayMonthly: 5,
    });
    const device = await devices.save(
      makeDevice({
        pushCountMonth: 5,
        pushMonthStart: new Date('2026-12-01T00:00:00Z'),
      }),
    );
    // burst only
    const other = await devices.save(makeDevice({ id: 'z' }));
    await service.consume(other, null, NOW);
    expect(
      service.throttledUntil(
        other,
        await service.resolveLimits(other, null),
        NOW,
      ),
    ).toEqual(new Date(NOW.getTime() + 60_000));
    expect(
      service.throttledUntil(
        device,
        await service.resolveLimits(device, null),
        NOW,
      ),
    ).toEqual(new Date('2027-01-01T00:00:00Z'));
  });

  describe('the widget reload bucket (planning#1443)', () => {
    it('holds a burst of 10, then refuses with its own scope and a retryAfter of one refill', async () => {
      const { devices, service } = build();
      const device = await devices.save(makeDevice());
      for (let i = 0; i < 10; i++) {
        expect(service.consumeWidget(device, NOW).allowed).toBe(true);
      }
      expect(service.consumeWidget(device, NOW)).toEqual({
        allowed: false,
        scope: 'widget',
        retryAfter: 300,
      });
    });

    it('gives one token back every 5 minutes', async () => {
      const { devices, service } = build();
      const device = await devices.save(makeDevice());
      for (let i = 0; i < 10; i++) service.consumeWidget(device, NOW);
      const early = new Date(NOW.getTime() + 299_000);
      expect(service.consumeWidget(device, early).allowed).toBe(false);
      const later = new Date(NOW.getTime() + 300_000);
      expect(service.consumeWidget(device, later).allowed).toBe(true);
      expect(service.consumeWidget(device, later).allowed).toBe(false);
    });

    it('is per device, and never spends the alert or call budget (nor the reverse)', async () => {
      const { devices, service } = build({ RateLimitRelayBurst: 1 });
      const device = await devices.save(makeDevice());
      const other = await devices.save(makeDevice({ id: 'other-device' }));
      for (let i = 0; i < 10; i++) service.consumeWidget(device, NOW);
      expect(service.consumeWidget(device, NOW).allowed).toBe(false);
      expect(service.consumeWidget(other, NOW).allowed).toBe(true);
      // The alert bucket (burst 1) is untouched by ten widget reloads.
      expect((await service.consume(device, null, NOW)).allowed).toBe(true);
      expect(devices.rows[0].pushCountDay).toBe(1);
      expect((await service.consume(device, null, NOW)).allowed).toBe(false);
      // ...and an exhausted alert bucket does not stop a fresh device's widget bucket.
      expect(service.consumeWidget(other, NOW).allowed).toBe(true);
    });
  });
});
