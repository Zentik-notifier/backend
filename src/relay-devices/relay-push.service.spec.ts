import {
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { hashRelayCredential } from './relay-credential.util';
import { isApnsTokenGone, RelayPushService } from './relay-push.service';
import { FakeRepo, makeActivities, makeDevice } from './relay-test-utils';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

const CREDENTIAL = 'rdc_' + 'k'.repeat(43);
const payload = () => ({
  aps: { alert: { title: 'Activity' }, 'mutable-content': 1 },
  e: 'envelope',
});

const sentOk = { success: true, results: [] };
const apnsFailure = (status: number, reason: string) => ({
  success: false,
  error: `APNs error: ${reason}`,
  results: [
    { result: { failed: [{ status: String(status), response: { reason } }] } },
  ],
});

async function build(
  over: {
    device?: Partial<RelayDevice>;
    limit?: any;
    send?: any;
    appAllowed?: boolean;
  } = {},
) {
  const devices = new FakeRepo<RelayDevice>();
  const hubs = new FakeRepo<RelayHub>(['hubId']);
  await devices.save(
    makeDevice({
      credentialHash: hashRelayCredential(CREDENTIAL),
      ...over.device,
    }),
  );
  const relay = { markGone: jest.fn() };
  const limits = {
    consume: jest.fn(async () => over.limit ?? { allowed: true }),
    resolveLimits: jest.fn(async () => ({
      burst: 30,
      daily: 1000,
      monthly: 0,
    })),
    consumeWalkie: jest.fn(() => over.limit ?? { allowed: true }),
    consumeWidget: jest.fn(() => over.limit ?? { allowed: true }),
    consumeLiveActivity: jest.fn(() => over.limit ?? { allowed: true }),
  };
  const settings = {
    isAllowedPushAppId: jest.fn(async () => over.appAllowed ?? true),
  };
  const ios = {
    sendPrebuilt: jest.fn(async (_req: unknown) => over.send ?? sentOk),
  };
  const { activities, activityRows } = makeActivities();
  const service = new RelayPushService(
    devices as any,
    hubs as any,
    relay as any,
    limits as any,
    settings as any,
    ios as any,
    activities,
  );
  return {
    activities,
    activityRows,
    service,
    devices,
    hubs,
    relay,
    limits,
    ios,
  };
}

describe('RelayPushService', () => {
  describe('collapse id', () => {
    const sentCollapse = (ios: { sendPrebuilt: jest.Mock }) =>
      ios.sendPrebuilt.mock.calls[0][0].payload.encrypted.collapseId;

    it('is a fixed-length hash of the authenticated hub and the hub id, within 64 bytes', async () => {
      const { service, ios } = await build();
      await service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '7:12',
      });
      const id = sentCollapse(ios);
      expect(id).not.toBe('7:12');
      expect(Buffer.byteLength(id)).toBeLessThanOrEqual(64);
      expect(id).toMatch(/^[\x21-\x7e]+$/);
    });

    it('differs between two hubs sending the same id', async () => {
      const a = await build({ device: { hubId: 'hub-aaaaaaa' } });
      const b = await build({ device: { hubId: 'hub-bbbbbbb' } });
      await a.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '7:12',
      });
      await b.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '7:12',
      });
      expect(sentCollapse(a.ios)).not.toBe(sentCollapse(b.ios));
    });

    it('is stable for the same hub and id, and differs for another id', async () => {
      const a = await build();
      const b = await build();
      await a.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '7:12',
      });
      await b.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '7:12',
      });
      expect(sentCollapse(a.ios)).toBe(sentCollapse(b.ios));
      await b.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '7:13',
      });
      expect(
        (b.ios.sendPrebuilt.mock.calls[1][0] as any).payload.encrypted
          .collapseId,
      ).not.toBe(sentCollapse(b.ios));
    });

    it('a device without a hub id is still scoped to its own registration', async () => {
      const a = await build({ device: { hubId: null, id: 'dev-a' } });
      const b = await build({ device: { hubId: null, id: 'dev-b' } });
      await a.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '1:2',
      });
      await b.service.push(CREDENTIAL, {
        payload: payload(),
        collapseId: '1:2',
      });
      expect(sentCollapse(a.ios)).not.toBe(sentCollapse(b.ios));
    });

    it('is ignored on the widget lane', async () => {
      const { service, ios } = await build({
        device: { widgetToken: 'ab'.repeat(32) },
      });
      await service.push(CREDENTIAL, {
        payload: { aps: { 'content-changed': true } },
        pushType: 'widgets',
        collapseId: '1:2',
      });
      expect(
        (ios.sendPrebuilt.mock.calls[0][0] as any).payload.encrypted.collapseId,
      ).toBeUndefined();
    });

    it('is ignored on the call lane', async () => {
      const { service, ios } = await build({
        device: { voipToken: 'cd'.repeat(32) },
      });
      await service.push(CREDENTIAL, {
        payload: { e: 'envelope', n: 'call-1', f: 'fp-1' },
        pushType: 'voip',
        collapseId: '1:2',
      });
      expect(
        (ios.sendPrebuilt.mock.calls[0][0] as any).payload.encrypted.collapseId,
      ).toBeUndefined();
    });
  });

  it('sends to the stored token and topic only (credential-only targeting)', async () => {
    const { service, ios, devices } = await build();
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).resolves.toEqual({ status: 'sent' });
    const req = ios.sendPrebuilt.mock.calls[0][0] as any;
    expect(req.deviceData.token).toBe(devices.rows[0].apnsToken);
    expect(req.payload.encrypted.topic).toBe('app.dominevo.viewer');
    expect(req.payload.encrypted.payload).toEqual(payload());
    expect(req.payload.encrypted.priority).toBe(10);
  });

  it('ignores a token or topic smuggled in the request', async () => {
    const { service, ios, devices } = await build();
    const dto: any = {
      payload: payload(),
      token: 'ff'.repeat(32),
      topic: 'com.evil.app',
      deviceData: { token: 'ee' },
    };
    await service.push(CREDENTIAL, dto);
    const req = ios.sendPrebuilt.mock.calls[0][0] as any;
    expect(req.deviceData.token).toBe(devices.rows[0].apnsToken);
    expect(req.payload.encrypted.topic).toBe('app.dominevo.viewer');
  });

  it('refuses an unknown credential', async () => {
    const { service, ios } = await build();
    await expect(
      service.push('rdc_' + 'n'.repeat(43), { payload: payload() }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ios.sendPrebuilt).not.toHaveBeenCalled();
  });

  it('answers 403 revoked and 410 gone without sending', async () => {
    const revoked = await build({ device: { status: 'revoked' } });
    await expect(
      revoked.service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const gone = await build({ device: { status: 'gone' } });
    await expect(
      gone.service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({
      status: 410,
      response: { status: 'gone', tokenKind: 'alert' },
    });
    expect(revoked.ios.sendPrebuilt).not.toHaveBeenCalled();
    expect(gone.ios.sendPrebuilt).not.toHaveBeenCalled();
  });

  it('refuses a blocked hub', async () => {
    const { service, hubs, ios } = await build();
    await hubs.save({ hubId: 'hub-0000001', blocked: true } as RelayHub);
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ios.sendPrebuilt).not.toHaveBeenCalled();
  });

  it('refuses a stored appId that left the allow-list', async () => {
    const { service, ios } = await build({ appAllowed: false });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ios.sendPrebuilt).not.toHaveBeenCalled();
  });

  it('refuses a payload of the wrong shape with 400', async () => {
    const { service, ios } = await build();
    const bad: any = payload();
    bad.aps.alert.subtitle = 'readable spam';
    await expect(
      service.push(CREDENTIAL, { payload: bad }),
    ).rejects.toMatchObject({ status: 400 });
    expect(ios.sendPrebuilt).not.toHaveBeenCalled();
  });

  it('answers 429 with retryAfter over the cap and does not send', async () => {
    const { service, ios } = await build({
      limit: { allowed: false, scope: 'daily', retryAfter: 600 },
    });
    const err = await service
      .push(CREDENTIAL, { payload: payload() })
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toEqual({
      status: 'rate-limited',
      scope: 'daily',
      retryAfter: 600,
    });
    expect(ios.sendPrebuilt).not.toHaveBeenCalled();
  });

  it('APNs 410 marks the device gone and tells the hub', async () => {
    const { service, relay } = await build({
      send: apnsFailure(410, 'Unregistered'),
    });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({ status: 410 });
    expect(relay.markGone).toHaveBeenCalledTimes(1);
  });

  it('APNs BadDeviceToken also marks the device gone', async () => {
    const { service, relay } = await build({
      send: apnsFailure(400, 'BadDeviceToken'),
    });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({ status: 410 });
    expect(relay.markGone).toHaveBeenCalled();
  });

  it('another APNs failure is a 502 that counts a failure and keeps the device', async () => {
    const { service, relay, devices } = await build({
      send: apnsFailure(500, 'InternalServerError'),
    });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({ status: 502 });
    expect(relay.markGone).not.toHaveBeenCalled();
    expect(devices.rows[0].failedCount).toBe(1);
    expect(devices.rows[0].status).toBe('active');
    expect(devices.rows[0].lastFailureReason).toBe('InternalServerError');
    expect(devices.rows[0].lastFailureAt).toBeInstanceOf(Date);
  });

  it('records the APNs reason when the token is gone', async () => {
    const { service, devices } = await build({
      send: apnsFailure(400, 'BadDeviceToken'),
    });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({ status: 410 });
    expect(devices.rows[0].lastFailureReason).toBe('BadDeviceToken');
    expect(devices.rows[0].lastFailureAt).toBeInstanceOf(Date);
  });

  it('records rate-limited when our own limiter refuses', async () => {
    const { service, devices } = await build({
      limit: { allowed: false, scope: 'daily', retryAfter: 5 },
    });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({ status: 429 });
    expect(devices.rows[0].lastFailureReason).toBe('rate-limited');
    expect(devices.rows[0].lastFailureAt).toBeInstanceOf(Date);
    expect(devices.rows[0].failedCount).toBe(0);
  });

  it('writes rate-limited history at most once a minute per device', async () => {
    const { service, devices } = await build({
      limit: { allowed: false, scope: 'daily', retryAfter: 5 },
    });
    const update = jest.spyOn(devices, 'update');
    for (let i = 0; i < 5; i++) {
      await expect(
        service.push(CREDENTIAL, { payload: payload() }),
      ).rejects.toMatchObject({ status: 429 });
    }
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('a failing history write still answers 429', async () => {
    const { service, devices } = await build({
      limit: { allowed: false, scope: 'daily', retryAfter: 5 },
    });
    jest.spyOn(devices, 'update').mockRejectedValue(new Error('db down'));
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).rejects.toMatchObject({ status: 429 });
    await new Promise((r) => setImmediate(r));
  });

  it('a later success keeps the failure history', async () => {
    const at = new Date('2026-12-01T00:00:00Z');
    const { service, devices } = await build({
      device: { lastFailureAt: at, lastFailureReason: 'TooManyRequests' },
    });
    await service.push(CREDENTIAL, { payload: payload() });
    expect(devices.rows[0].lastFailureAt).toEqual(at);
    expect(devices.rows[0].lastFailureReason).toBe('TooManyRequests');
  });

  it('there is no idle garbage collection: an old device with no activity still sends', async () => {
    const { service } = await build({
      device: { lastSeenAt: new Date('2020-01-01'), lastPushAt: null },
    });
    await expect(
      service.push(CREDENTIAL, { payload: payload() }),
    ).resolves.toEqual({ status: 'sent' });
  });
});

describe('isApnsTokenGone', () => {
  it('detects 410 and BadDeviceToken only', () => {
    expect(isApnsTokenGone(apnsFailure(410, 'x') as any)).toBe(true);
    expect(isApnsTokenGone(apnsFailure(400, 'BadDeviceToken') as any)).toBe(
      true,
    );
    expect(isApnsTokenGone(apnsFailure(429, 'TooManyRequests') as any)).toBe(
      false,
    );
    expect(isApnsTokenGone({ success: false } as any)).toBe(false);
  });

  describe('voip push', () => {
    const VOIP = 'ab'.repeat(32);
    const call = () => ({ e: 'envelope', n: 'call-1', f: 'fp-1' });

    it('goes to the voip token with the voip topic, type and expiration', async () => {
      const { service, ios, limits } = await build({
        device: { voipToken: VOIP },
      });
      await expect(
        service.push(CREDENTIAL, {
          payload: call(),
          pushType: 'voip',
          priority: 5,
          expiration: 1900000000,
        }),
      ).resolves.toEqual({ status: 'sent' });
      const req = ios.sendPrebuilt.mock.calls[0][0] as any;
      expect(req.deviceData.token).toBe(VOIP);
      expect(req.payload.encrypted).toMatchObject({
        topic: 'app.dominevo.viewer.voip',
        pushType: 'voip',
        priority: 10,
        expiry: 1900000000,
        payload: call(),
      });
      expect(limits.consume).toHaveBeenCalledTimes(1);
    });

    it('is refused with a typed 422 when the device has no voip token', async () => {
      const { service, ios, limits } = await build();
      await expect(
        service.push(CREDENTIAL, { payload: call(), pushType: 'voip' }),
      ).rejects.toMatchObject({
        status: 422,
        response: { status: 'no-voip-token' },
      });
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
      expect(limits.consume).not.toHaveBeenCalled();
    });

    it('refuses aps on a voip push before sending', async () => {
      const { service, ios } = await build({ device: { voipToken: VOIP } });
      await expect(
        service.push(CREDENTIAL, { payload: payload(), pushType: 'voip' }),
      ).rejects.toMatchObject({ status: 400 });
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('is rate limited like an alert push', async () => {
      const { service, ios } = await build({
        device: { voipToken: VOIP },
        limit: { allowed: false, scope: 'burst', retryAfter: 3 },
      });
      await expect(
        service.push(CREDENTIAL, { payload: call(), pushType: 'voip' }),
      ).rejects.toMatchObject({ status: 429 });
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('a dead voip token clears only that token, not the device', async () => {
      const { service, devices, relay } = await build({
        device: { voipToken: VOIP },
        send: apnsFailure(410, 'Unregistered'),
      });
      await expect(
        service.push(CREDENTIAL, { payload: call(), pushType: 'voip' }),
      ).rejects.toMatchObject({ status: 410 });
      expect(devices.rows[0].voipToken).toBeNull();
      expect(relay.markGone).not.toHaveBeenCalled();
    });

    it('a voip push to a gone device says the alert token is the dead one', async () => {
      const { service } = await build({
        device: { voipToken: VOIP, status: 'gone' },
      });
      await expect(
        service.push(CREDENTIAL, { payload: call(), pushType: 'voip' }),
      ).rejects.toMatchObject({
        status: 410,
        response: { tokenKind: 'alert' },
      });
    });

    it('an alert push never uses the voip token', async () => {
      const { service, ios, devices } = await build({
        device: { voipToken: VOIP },
      });
      await service.push(CREDENTIAL, { payload: payload() });
      const req = ios.sendPrebuilt.mock.calls[0][0] as any;
      expect(req.deviceData.token).toBe(devices.rows[0].apnsToken);
      expect(req.payload.encrypted.pushType).toBeUndefined();
      expect(req.payload.encrypted.topic).toBe('app.dominevo.viewer');
    });
  });

  describe('walkie wakes (planning#1305)', () => {
    const PTT = 'cd'.repeat(32);
    const WATCH = 'ef'.repeat(32);
    const wake = () => ({ e: 'envelope', n: 'session-1', f: 'fp-1' });

    it('pushtotalk goes to the PTChannel token with the voip-ptt topic and push type', async () => {
      const { service, ios, limits } = await build({
        device: { pushToTalkToken: PTT, voipToken: 'ab'.repeat(32) },
      });
      await expect(
        service.push(CREDENTIAL, {
          payload: wake(),
          pushType: 'pushtotalk',
          priority: 5,
          expiration: 0,
        }),
      ).resolves.toEqual({ status: 'sent' });
      const req = ios.sendPrebuilt.mock.calls[0][0] as any;
      expect(req.deviceData.token).toBe(PTT);
      expect(req.payload.encrypted).toMatchObject({
        topic: 'app.dominevo.viewer.voip-ptt',
        pushType: 'pushtotalk',
        priority: 10,
        expiry: 0,
        payload: wake(),
      });
      expect(limits.consumeWalkie).toHaveBeenCalledTimes(1);
      expect(limits.consume).not.toHaveBeenCalled();
    });

    it('a walkie wake never spends the call-push bucket, and its own limit answers 429', async () => {
      const { service, ios, limits } = await build({
        device: { pushToTalkToken: PTT, watchVoipToken: WATCH },
        limit: { allowed: false, scope: 'burst', retryAfter: 7 },
      });
      for (const request of [
        { payload: wake(), pushType: 'pushtotalk' as const },
        {
          payload: wake(),
          pushType: 'voip' as const,
          tokenKind: 'watch-voip' as const,
        },
      ]) {
        await expect(service.push(CREDENTIAL, request)).rejects.toMatchObject({
          status: 429,
        });
      }
      expect(limits.consume).not.toHaveBeenCalled();
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('a voip push naming watch-voip goes to the watch token and the watch topic', async () => {
      const { service, ios } = await build({
        device: { watchVoipToken: WATCH, voipToken: 'ab'.repeat(32) },
      });
      await service.push(CREDENTIAL, {
        payload: wake(),
        pushType: 'voip',
        tokenKind: 'watch-voip',
        expiration: 0,
      });
      const req = ios.sendPrebuilt.mock.calls[0][0] as any;
      expect(req.deviceData.token).toBe(WATCH);
      expect(req.payload.encrypted).toMatchObject({
        topic: 'app.dominevo.viewer.watchkitapp.voip',
        pushType: 'voip',
        priority: 10,
      });
    });

    it('is refused with a typed 422, before the limiter, when the token is missing', async () => {
      const { service, ios, limits } = await build({ device: {} });
      await expect(
        service.push(CREDENTIAL, { payload: wake(), pushType: 'pushtotalk' }),
      ).rejects.toMatchObject({ response: { status: 'no-ptt-token' } });
      await expect(
        service.push(CREDENTIAL, {
          payload: wake(),
          pushType: 'voip',
          tokenKind: 'watch-voip',
        }),
      ).rejects.toMatchObject({ response: { status: 'no-watch-token' } });
      expect(limits.consume).not.toHaveBeenCalled();
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('refuses aps on a pushtotalk push, like on a voip push', async () => {
      const { service, ios } = await build({
        device: { pushToTalkToken: PTT },
      });
      await expect(
        service.push(CREDENTIAL, {
          payload: payload(),
          pushType: 'pushtotalk',
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('a token kind on an alert push is refused', async () => {
      const { service } = await build({ device: { watchVoipToken: WATCH } });
      await expect(
        service.push(CREDENTIAL, {
          payload: payload(),
          tokenKind: 'watch-voip',
        }),
      ).rejects.toMatchObject({ response: { status: 'invalid-token-kind' } });
    });

    it('a dead PTChannel token is cleared alone and the 410 names its kind', async () => {
      const { service, devices, relay } = await build({
        device: { pushToTalkToken: PTT, watchVoipToken: WATCH },
        send: apnsFailure(410, 'Unregistered'),
      });
      await expect(
        service.push(CREDENTIAL, { payload: wake(), pushType: 'pushtotalk' }),
      ).rejects.toMatchObject({
        status: 410,
        response: { status: 'gone', tokenKind: 'pushtotalk' },
      });
      expect(devices.rows[0].pushToTalkToken).toBeNull();
      expect(devices.rows[0].watchVoipToken).toBe(WATCH);
      expect(relay.markGone).not.toHaveBeenCalled();
    });

    it('a dead watch token is cleared alone and the 410 names its kind', async () => {
      const { service, devices } = await build({
        device: { pushToTalkToken: PTT, watchVoipToken: WATCH },
        send: apnsFailure(410, 'Unregistered'),
      });
      await expect(
        service.push(CREDENTIAL, {
          payload: wake(),
          pushType: 'voip',
          tokenKind: 'watch-voip',
        }),
      ).rejects.toMatchObject({
        status: 410,
        response: { status: 'gone', tokenKind: 'watch-voip' },
      });
      expect(devices.rows[0].watchVoipToken).toBeNull();
      expect(devices.rows[0].pushToTalkToken).toBe(PTT);
    });
  });

  describe('widget reloads (planning#1443)', () => {
    const WIDGET = '9a'.repeat(32);
    const reload = () => ({ aps: { 'content-changed': true } });

    it('goes to the widget token with the push-type.widgets topic and type, at priority 5 whatever the caller asks', async () => {
      const { service, ios, limits } = await build({
        device: { widgetToken: WIDGET },
      });
      await expect(
        service.push(CREDENTIAL, {
          payload: reload(),
          pushType: 'widgets',
          priority: 10,
        }),
      ).resolves.toEqual({ status: 'sent' });
      const req = ios.sendPrebuilt.mock.calls[0][0] as any;
      expect(req.deviceData.token).toBe(WIDGET);
      expect(req.payload.encrypted).toMatchObject({
        topic: 'app.dominevo.viewer.push-type.widgets',
        pushType: 'widgets',
        priority: 5,
        payload: reload(),
      });
      expect(limits.consumeWidget).toHaveBeenCalledTimes(1);
      expect(limits.consume).not.toHaveBeenCalled();
      expect(limits.consumeWalkie).not.toHaveBeenCalled();
    });

    it('is refused with a typed 422, before the limiter, when there is no widget token', async () => {
      const { service, ios, limits } = await build({ device: {} });
      await expect(
        service.push(CREDENTIAL, { payload: reload(), pushType: 'widgets' }),
      ).rejects.toMatchObject({
        status: 422,
        response: { status: 'no-widget-token' },
      });
      expect(limits.consumeWidget).not.toHaveBeenCalled();
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('refuses a token kind and any other payload', async () => {
      const { service, ios } = await build({ device: { widgetToken: WIDGET } });
      await expect(
        service.push(CREDENTIAL, {
          payload: reload(),
          pushType: 'widgets',
          tokenKind: 'watch-voip',
        }),
      ).rejects.toMatchObject({ response: { status: 'invalid-token-kind' } });
      await expect(
        service.push(CREDENTIAL, {
          payload: { aps: { 'content-changed': true, badge: 1 } },
          pushType: 'widgets',
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: { status: 'invalid-payload' },
      });
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('its own limit answers 429 with the widget scope, and the alert budget is never spent', async () => {
      const { service, ios, limits } = await build({
        device: { widgetToken: WIDGET },
        limit: { allowed: false, scope: 'widget', retryAfter: 300 },
      });
      await expect(
        service.push(CREDENTIAL, { payload: reload(), pushType: 'widgets' }),
      ).rejects.toMatchObject({
        status: 429,
        response: { status: 'rate-limited', scope: 'widget', retryAfter: 300 },
      });
      expect(limits.consume).not.toHaveBeenCalled();
      expect(ios.sendPrebuilt).not.toHaveBeenCalled();
    });

    it('an alert push never spends the widget bucket', async () => {
      const { service, limits } = await build({
        device: { widgetToken: WIDGET },
      });
      await service.push(CREDENTIAL, { payload: payload() });
      expect(limits.consume).toHaveBeenCalledTimes(1);
      expect(limits.consumeWidget).not.toHaveBeenCalled();
    });

    it('a dead widget token is cleared alone and the 410 names its kind', async () => {
      const { service, devices, relay } = await build({
        device: {
          widgetToken: WIDGET,
          pushToTalkToken: 'cd'.repeat(32),
          voipToken: 'ab'.repeat(32),
        },
        send: apnsFailure(410, 'Unregistered'),
      });
      const alertToken = devices.rows[0].apnsToken;
      await expect(
        service.push(CREDENTIAL, { payload: reload(), pushType: 'widgets' }),
      ).rejects.toMatchObject({
        status: 410,
        response: { status: 'gone', tokenKind: 'widgets' },
      });
      expect(devices.rows[0].widgetToken).toBeNull();
      expect(devices.rows[0].pushToTalkToken).toBe('cd'.repeat(32));
      expect(devices.rows[0].voipToken).toBe('ab'.repeat(32));
      expect(devices.rows[0].apnsToken).toBe(alertToken);
      expect(devices.rows[0].status).toBe('active');
      expect(relay.markGone).not.toHaveBeenCalled();
    });
  });
});
