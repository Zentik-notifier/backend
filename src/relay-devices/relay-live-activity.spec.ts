import { Logger } from '@nestjs/common';
import { hashRelayCredential } from './relay-credential.util';
import { RelayDevice } from './relay-device.entity';
import {
  RELAY_LIVE_ACTIVITY_BURST,
  RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE,
  RELAY_LIVE_ACTIVITY_PENDING_RETRY_S,
  RELAY_LIVE_ACTIVITY_REFILL_MS,
  RELAY_LIVE_ACTIVITY_TTL_MS,
} from './relay-devices.constants';
import { RelayPushDto } from './dto/relay-devices.dto';
import { RelayHub } from './relay-hub.entity';
import { RelayLimitsService } from './relay-limits.service';
import { liveActivityIdOf } from './relay-live-activities.service';
import { validateRelayPayload } from './relay-payload.validator';
import { RelayPushService } from './relay-push.service';
import { FakeRepo, makeActivities, makeDevice } from './relay-test-utils';

const CREDENTIAL = 'rdc_' + 'k'.repeat(43);
const START_TOKEN = 'a1'.repeat(80);
const UPDATE_TOKEN = 'b2'.repeat(80);
const DEVICE_ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-25T18:00:00Z');

const sealed = (e: string) => ({ v: 1, f: 'fingerprint', e });
const startAps = (): Record<string, unknown> => ({
  timestamp: 1798221600,
  event: 'start',
  'content-state': sealed('Y29udGVudA=='),
  'attributes-type': 'DominevoLiveAttributes',
  attributes: sealed('YXR0cmlidXRlcw=='),
  'input-push-token': 1,
  alert: { title: 'Something is running at home' },
});
const updateAps = (event: 'update' | 'end' = 'update') => ({
  timestamp: 1798221700,
  event,
  'content-state': sealed('Y29udGVudDI='),
});
// A literal: the phone and the hub derive the same id, and pin the same pair.
const ACTIVITY = 'D35pKmrZJSEJZkAQwEIsHIoik8CkiydTMRuBHyFzE1Y';

const start = (): RelayPushDto => ({
  payload: { aps: startAps() },
  pushType: 'liveactivity',
  priority: 10,
});
const update = (event: 'update' | 'end' = 'update'): RelayPushDto => ({
  payload: { aps: updateAps(event) },
  pushType: 'liveactivity',
  priority: 5,
  activityId: ACTIVITY,
});

const failure = (status: number, reason: string) => ({
  success: false,
  error: reason,
  results: [
    { result: { failed: [{ status: String(status), response: { reason } }] } },
  ],
});

async function build(device: Partial<RelayDevice> = {}) {
  const devices = new FakeRepo<RelayDevice>();
  await devices.save(
    makeDevice({
      credentialHash: hashRelayCredential(CREDENTIAL),
      liveActivityStartToken: START_TOKEN,
      ...device,
    }),
  );
  const hubs = new FakeRepo<RelayHub>(['hubId']);
  const { activities, activityRows } = makeActivities();
  const settings = {
    isAllowedPushAppId: jest.fn(async () => true),
    getNumberValue: jest.fn(
      async (_type: unknown, fallback: number) => fallback,
    ),
  };
  const limits = new RelayLimitsService(devices as any, settings as any);
  const relay = { markGone: jest.fn() };
  const send = jest.fn(
    async (_request: any): Promise<any> => ({
      success: true,
      results: [],
    }),
  );
  const service = new RelayPushService(
    devices as any,
    hubs as any,
    relay as any,
    limits,
    settings as any,
    { sendPrebuilt: send } as any,
    activities,
  );
  return { service, devices, activities, activityRows, relay, send };
}

describe('liveactivity payload', () => {
  const problems = (aps: Record<string, unknown>, root = {}) =>
    validateRelayPayload({ aps, ...root }, 'liveactivity');

  it('accepts a start, an update and an end with every field the hub sends', () => {
    expect(
      problems({
        ...startAps(),
        'stale-date': 1798225200,
        'relevance-score': 80,
      }),
    ).toEqual([]);
    expect(problems(updateAps())).toEqual([]);
    expect(
      problems({ ...updateAps('end'), 'dismissal-date': 1798225200 }),
    ).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a start without an alert', { ...startAps(), alert: undefined }],
    [
      'an alert with a sound',
      { ...startAps(), alert: { title: 'x', sound: 'default' } },
    ],
    ['readable content', { ...updateAps(), 'content-state': { title: 'x' } }],
    [
      'a readable field beside the sealed ones',
      { ...updateAps(), 'content-state': { ...sealed('YQ=='), name: 'x' } },
    ],
    [
      'text that is not an envelope',
      { ...updateAps(), 'content-state': sealed('Washing machine') },
    ],
    [
      'attributes that are not sealed',
      { ...startAps(), attributes: { id: 7 } },
    ],
    ['attributes on an update', { ...updateAps(), attributes: sealed('YQ==') }],
    ['a dismissal date on an update', { ...updateAps(), 'dismissal-date': 1 }],
    [
      'a start that asks for no token',
      { ...startAps(), 'input-push-token': 0 },
    ],
    ['a channel', { ...startAps(), 'input-push-channel': 'x' }],
    ['an unknown event', { ...updateAps(), event: 'pause' }],
    ['a timestamp in milliseconds text', { ...updateAps(), timestamp: '1' }],
    ['another aps key', { ...updateAps(), badge: 1 }],
    ['an alert on an update', { ...updateAps(), alert: { title: 'x' } }],
    ['an alert on an end', { ...updateAps('end'), alert: { title: 'x' } }],
  ])('refuses %s', (_name, aps) => {
    expect(problems(aps)).not.toEqual([]);
  });

  it('refuses a root key and more than 4 KB', () => {
    expect(problems(updateAps(), { e: 'x' })).not.toEqual([]);
    expect(
      problems({ ...updateAps(), 'content-state': sealed('A'.repeat(4096)) }),
    ).not.toEqual([]);
  });
});

describe('liveactivity push', () => {
  it('a start goes to the start token, on its own topic, and answers the activity id', async () => {
    const { service, send, activities, activityRows, devices } = await build();
    await expect(service.push(CREDENTIAL, start())).resolves.toEqual({
      status: 'sent',
      activityId: ACTIVITY,
    });
    const request = send.mock.calls[0][0];
    expect(request.deviceData.token).toBe(START_TOKEN);
    expect(request.payload.encrypted).toMatchObject({
      topic: 'app.dominevo.viewer.push-type.liveactivity',
      pushType: 'liveactivity',
      priority: 10,
    });
    expect(activityRows.rows).toMatchObject([
      { deviceId: DEVICE_ID, activityId: ACTIVITY, token: null },
    ]);
    // Its alert is readable, so it counts as one; an update shows nothing and does not.
    expect(devices.rows[0].pushCount).toBe(1);
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    await service.push(CREDENTIAL, update());
    expect(devices.rows[0].pushCount).toBe(1);
  });

  it.each([
    ['burst', { limitBurst: 1 }],
    ['daily', { limitDaily: 1 }],
    ['monthly', { limitMonthly: 1 }],
  ])(
    'a start obeys the %s cap of the alerts, and shares it with them',
    async (scope, cap) => {
      const alert = {
        payload: {
          aps: { alert: { title: 'Activity' }, 'mutable-content': 1 },
          e: 'envelope',
        },
      };
      const refused = {
        status: 429,
        response: { status: 'rate-limited', scope },
      };
      const { service, send, activities, activityRows } = await build(cap);
      await service.push(CREDENTIAL, start());
      await expect(service.push(CREDENTIAL, start())).rejects.toMatchObject(
        refused,
      );
      await expect(service.push(CREDENTIAL, alert)).rejects.toMatchObject(
        refused,
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(activityRows.rows).toHaveLength(1);
      // An update shows no alert: the caps do not stop it.
      await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
      await expect(service.push(CREDENTIAL, update())).resolves.toMatchObject({
        status: 'sent',
      });
    },
  );

  it('starts refused by their own bucket do not eat the budget of the alerts', async () => {
    const { service, devices } = await build();
    for (let i = 0; i < RELAY_LIVE_ACTIVITY_BURST; i++) {
      await service.push(CREDENTIAL, start());
    }
    await expect(service.push(CREDENTIAL, start())).rejects.toMatchObject({
      response: { scope: 'live-activity' },
    });
    expect(devices.rows[0].pushCount).toBe(RELAY_LIVE_ACTIVITY_BURST);
  });

  it('a repeated start keeps the running activity when APNs refuses it', async () => {
    const { service, send, activities, activityRows } = await build();
    await service.push(CREDENTIAL, start());
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    const before = { ...activityRows.rows[0] };
    for (const answer of [
      failure(503, 'ServiceUnavailable'),
      failure(410, 'Unregistered'),
    ]) {
      send.mockResolvedValueOnce(answer);
      await expect(service.push(CREDENTIAL, start())).rejects.toMatchObject({
        status: expect.any(Number),
      });
      expect(activityRows.rows).toEqual([before]);
    }
  });

  it('a repeated start APNs took keeps the token and lives its own 12 hours', async () => {
    const { service, activities, activityRows } = await build();
    const earlier = new Date(Date.now() - RELAY_LIVE_ACTIVITY_TTL_MS / 2);
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN, earlier);
    await service.push(CREDENTIAL, start());
    expect(activityRows.rows).toHaveLength(1);
    expect(activityRows.rows[0].token).toBe(UPDATE_TOKEN);
    expect(activityRows.rows[0].expiresAt.getTime()).toBeGreaterThan(
      Date.now() + RELAY_LIVE_ACTIVITY_TTL_MS - 60_000,
    );
  });

  it('a new start APNs refused leaves no row', async () => {
    const { service, send, activityRows } = await build();
    send.mockResolvedValueOnce(failure(503, 'ServiceUnavailable'));
    await expect(service.push(CREDENTIAL, start())).rejects.toMatchObject({
      status: 502,
    });
    expect(activityRows.rows).toEqual([]);
  });

  it('a pending activity is no warning, and says when to ask again', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      const { service } = await build();
      await service.push(CREDENTIAL, start());
      await expect(service.push(CREDENTIAL, update())).rejects.toMatchObject({
        status: 422,
        response: {
          status: 'activity-pending',
          retryAfter: RELAY_LIVE_ACTIVITY_PENDING_RETRY_S.min,
        },
      });
      expect(warn).not.toHaveBeenCalled();
      await expect(
        service.push(CREDENTIAL, { ...update(), activityId: 'x'.repeat(43) }),
      ).rejects.toMatchObject({ response: { status: 'no-activity' } });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('a token the phone reports while the start is still being sent is kept', async () => {
    const { service, send, activities } = await build();
    send.mockImplementationOnce(async () => {
      await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
      return { success: true, results: [] };
    });
    await service.push(CREDENTIAL, start());
    expect(await activities.lookup(DEVICE_ID, ACTIVITY)).toEqual({
      kind: 'ready',
      token: UPDATE_TOKEN,
    });
  });

  it('names the two reasons an update cannot go: not reported yet, and not known', async () => {
    const { service, send } = await build();
    await expect(service.push(CREDENTIAL, update())).rejects.toMatchObject({
      status: 422,
      response: { status: 'no-activity' },
    });
    await service.push(CREDENTIAL, start());
    await expect(service.push(CREDENTIAL, update())).rejects.toMatchObject({
      status: 422,
      response: { status: 'activity-pending' },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('an update goes to the reported token at the asked priority; an end drops it', async () => {
    const { service, send, activities, activityRows } = await build();
    await service.push(CREDENTIAL, start());
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    await service.push(CREDENTIAL, update());
    expect(send.mock.calls[1][0]).toMatchObject({
      deviceData: { token: UPDATE_TOKEN },
      payload: { encrypted: { priority: 5, pushType: 'liveactivity' } },
    });
    await service.push(CREDENTIAL, update('end'));
    expect(activityRows.rows).toEqual([]);
  });

  it('an end APNs did not take keeps the activity, so it can be sent again', async () => {
    const { service, send, activities, activityRows } = await build();
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    send.mockResolvedValueOnce(failure(503, 'ServiceUnavailable'));
    await expect(service.push(CREDENTIAL, update('end'))).rejects.toMatchObject(
      { status: 502 },
    );
    expect(activityRows.rows).toHaveLength(1);
  });

  it('410 on an update ends that activity only; on a start it clears the start token only', async () => {
    const { service, send, activities, activityRows, devices, relay } =
      await build();
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    send.mockResolvedValueOnce(failure(410, 'Unregistered'));
    await expect(service.push(CREDENTIAL, update())).rejects.toMatchObject({
      status: 410,
      response: { status: 'gone', tokenKind: 'live-activity' },
    });
    expect(activityRows.rows).toEqual([]);
    expect(devices.rows[0].liveActivityStartToken).toBe(START_TOKEN);
    send.mockResolvedValueOnce(failure(410, 'Unregistered'));
    await expect(service.push(CREDENTIAL, start())).rejects.toMatchObject({
      status: 410,
      response: { status: 'gone', tokenKind: 'live-activity-start' },
    });
    expect(devices.rows[0]).toMatchObject({
      liveActivityStartToken: null,
      status: 'active',
      apnsToken: 'aa'.repeat(32),
    });
    expect(activityRows.rows).toEqual([]);
    expect(relay.markGone).not.toHaveBeenCalled();
  });

  it('refuses a start for a phone that cannot, and malformed requests, before any send', async () => {
    const { service, send, devices } = await build();
    const bad: RelayPushDto[] = [
      { ...start(), priority: 7 },
      { ...start(), priority: undefined },
      { ...start(), activityId: ACTIVITY },
      { ...update(), activityId: undefined },
      { payload: { aps: {}, e: 'x' }, activityId: ACTIVITY },
    ];
    for (const dto of bad) {
      await expect(service.push(CREDENTIAL, dto)).rejects.toMatchObject({
        status: 400,
        response: { status: 'invalid-payload' },
      });
    }
    devices.rows[0].liveActivityStartToken = null;
    await expect(service.push(CREDENTIAL, start())).rejects.toMatchObject({
      status: 422,
      response: { status: 'no-live-start-token' },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('has its own bucket: the 21st push waits, and an alert still goes', async () => {
    const { service, activities } = await build();
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    for (let i = 0; i < RELAY_LIVE_ACTIVITY_BURST; i++) {
      await service.push(CREDENTIAL, update());
    }
    await expect(service.push(CREDENTIAL, update())).rejects.toMatchObject({
      status: 429,
      response: { status: 'rate-limited', scope: 'live-activity' },
    });
    await expect(
      service.push(CREDENTIAL, {
        payload: {
          aps: { alert: { title: 'Activity' }, 'mutable-content': 1 },
          e: 'envelope',
        },
      }),
    ).resolves.toEqual({ status: 'sent' });
  });
});

describe('relay live activity table', () => {
  it('derives the id the phone and the hub derive', () => {
    expect(liveActivityIdOf('YXR0cmlidXRlcw==')).toBe(ACTIVITY);
  });

  it('the longer an activity is pending, the later to ask again', async () => {
    const { activities } = makeActivities();
    await activities.open(DEVICE_ID, ACTIVITY, NOW);
    const after = (seconds: number) =>
      activities.lookup(
        DEVICE_ID,
        ACTIVITY,
        new Date(NOW.getTime() + seconds * 1000),
      );
    expect(await after(0)).toEqual({ kind: 'pending', retryAfter: 5 });
    expect(await after(60)).toEqual({ kind: 'pending', retryAfter: 60 });
    expect(await after(3600)).toEqual({ kind: 'pending', retryAfter: 300 });
  });

  it('a token gives nothing after 12 hours, and the cleanup deletes the row', async () => {
    const { activities, activityRows } = makeActivities();
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN, NOW);
    const later = new Date(NOW.getTime() + RELAY_LIVE_ACTIVITY_TTL_MS);
    expect(await activities.lookup(DEVICE_ID, ACTIVITY, later)).toEqual({
      kind: 'unknown',
    });
    expect(await activities.deleteExpired(new Date(later.getTime() + 1))).toBe(
      1,
    );
    expect(activityRows.rows).toEqual([]);
  });

  it('a rotated token replaces the old one and does not extend the life', async () => {
    const { activities, activityRows } = makeActivities();
    await activities.open(DEVICE_ID, ACTIVITY, NOW);
    const expires = activityRows.rows[0].expiresAt;
    await activities.setToken(DEVICE_ID, ACTIVITY, UPDATE_TOKEN);
    await activities.setToken(DEVICE_ID, ACTIVITY, 'cc'.repeat(32));
    expect(activityRows.rows).toMatchObject([
      { token: 'cc'.repeat(32), expiresAt: expires },
    ]);
  });

  it('keeps a bounded number per device, the newest ones, and leaves other devices alone', async () => {
    const { activities, activityRows } = makeActivities();
    await activities.open('other', ACTIVITY, NOW);
    const total = RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE + 3;
    for (let i = 0; i < total; i++) {
      await activities.open(DEVICE_ID, `a${i}`, new Date(NOW.getTime() + i));
    }
    const mine = activityRows.rows.filter((r) => r.deviceId === DEVICE_ID);
    expect(mine).toHaveLength(RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE);
    expect(mine.map((r) => r.activityId)).toContain(`a${total - 1}`);
    expect(mine.map((r) => r.activityId)).not.toContain('a0');
    expect(activityRows.rows).toHaveLength(
      RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE + 1,
    );
  });

  it('gives one push back after the refill time', () => {
    const limits = new RelayLimitsService({} as any, {} as any);
    const device = makeDevice();
    for (let i = 0; i < RELAY_LIVE_ACTIVITY_BURST; i++) {
      expect(limits.consumeLiveActivity(device, NOW).allowed).toBe(true);
    }
    expect(limits.consumeLiveActivity(device, NOW).allowed).toBe(false);
    const later = new Date(NOW.getTime() + RELAY_LIVE_ACTIVITY_REFILL_MS);
    expect(limits.consumeLiveActivity(device, later).allowed).toBe(true);
    expect(limits.consumeLiveActivity(device, later).allowed).toBe(false);
  });
});
