import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ServerSettingType } from '../entities/server-setting.entity';
import {
  AppAttestVerifier,
  VerifyAssertionInput,
  VerifyAttestationInput,
} from './app-attest.verifier';
import { RegisterRelayDeviceDto } from './dto/relay-devices.dto';
import { hashRelayCredential } from './relay-credential.util';
import { RelayDevicesService } from './relay-devices.service';
import { FakeRepo, makeActivities, makeDevice } from './relay-test-utils';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';

const TOKEN = 'ab'.repeat(32);
const CHALLENGE = 'A'.repeat(43);

const registerDto = (over: Partial<RegisterRelayDeviceDto> = {}) =>
  ({
    keyId: 'a2V5LTE=',
    attestation: 'YXR0ZXN0',
    challenge: CHALLENGE,
    appId: 'app.dominevo.viewer',
    apnsToken: TOKEN,
    hubId: 'hub-0000001',
    ...over,
  }) as RegisterRelayDeviceDto;

function build(opts: { appAllowed?: boolean } = {}) {
  const devices = new FakeRepo<RelayDevice>();
  const hubs = new FakeRepo<RelayHub>(['hubId']);
  const live = new Set<string>([CHALLENGE, 'B'.repeat(43), 'D'.repeat(43)]);
  const challenges = {
    create: (x: unknown) => x,
    save: jest.fn(),
    delete: jest.fn(async ({ id }: { id: string }) => ({
      affected: live.delete(id) ? 1 : 0,
    })),
  };
  const settings = {
    isAllowedPushAppId: jest.fn(async () => opts.appAllowed ?? true),
    getStringValue: jest.fn(async (t: ServerSettingType) =>
      t === ServerSettingType.ApnTeamId ? 'TEAM123456' : null,
    ),
    getBooleanValue: jest.fn(async () => true),
  };
  const events = {
    trackRelayDeviceRegistered: jest.fn(),
    trackRelayDeviceUpdated: jest.fn(),
    trackRelayDeviceRevoked: jest.fn(),
    trackRelayDeviceGone: jest.fn(),
  };
  const verifier: jest.Mocked<AppAttestVerifier> = {
    verifyAttestation: jest.fn(async (_input: VerifyAttestationInput) => ({
      publicKey: 'PEM-KEY',
      receipt: Buffer.from('r'),
      environment: 'production' as const,
    })),
    verifyAssertion: jest.fn(async (_input: VerifyAssertionInput) => ({
      signCount: 1,
    })),
  };
  const { activities, activityRows } = makeActivities();
  const service = new RelayDevicesService(
    devices as any,
    challenges as any,
    hubs as any,
    settings as any,
    events as any,
    verifier,
    activities,
  );
  return {
    service,
    activityRows,
    activities,
    devices,
    hubs,
    challenges,
    settings,
    events,
    verifier,
    live,
  };
}

describe('RelayDevicesService.register', () => {
  it('stores the credential only as a hash and returns it once', async () => {
    const { service, devices } = build();
    const res = await service.register(registerDto(), '1.2.3.4');

    expect(res.sendCredential).toMatch(/^rdc_/);
    expect(devices.rows).toHaveLength(1);
    const row = devices.rows[0];
    expect(row.credentialHash).toBe(hashRelayCredential(res.sendCredential));
    expect(JSON.stringify(row)).not.toContain(res.sendCredential);
    expect(row.credentialPrefix).toBe(res.sendCredential.slice(0, 10));
    expect(row.environment).toBe('production');
    expect(row.hubId).toBe('hub-0000001');
  });

  it('stores appVersion and defaults tokenKind to apns; the signed canonical is unchanged', async () => {
    const { service, devices, verifier } = build();
    await service.register(registerDto({ appVersion: '1.4.2 (87)' }), 'ip');
    expect(devices.rows[0].appVersion).toBe('1.4.2 (87)');
    expect(devices.rows[0].tokenKind).toBe('apns');
    // appVersion is NOT signed: an old app's signature still verifies
    expect(verifier.verifyAttestation.mock.calls[0][0].challenge).toBe(
      `v1|register|${CHALLENGE}|app.dominevo.viewer|hub-0000001|${TOKEN}`,
    );
  });

  it('registers without appVersion (older apps)', async () => {
    const { service, devices } = build();
    await service.register(registerDto(), 'ip');
    expect(devices.rows[0].appVersion).toBeNull();
  });

  it('refuses a wrong attestation and stores nothing', async () => {
    const { service, devices, verifier, events } = build();
    verifier.verifyAttestation.mockRejectedValueOnce(new Error('bad nonce'));
    await expect(service.register(registerDto(), 'ip')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(devices.rows).toHaveLength(0);
    expect(events.trackRelayDeviceRegistered).not.toHaveBeenCalled();
  });

  it('refuses a development-environment attestation (no dev exemption)', async () => {
    const { service, devices, verifier } = build();
    verifier.verifyAttestation.mockResolvedValueOnce({
      publicKey: 'k',
      receipt: Buffer.alloc(0),
      environment: 'development',
    });
    await expect(service.register(registerDto(), 'ip')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(devices.rows).toHaveLength(0);
  });

  it('binds the attestation to the challenge, app, hub and token', async () => {
    const { service, verifier } = build();
    await service.register(registerDto(), 'ip');
    const call = verifier.verifyAttestation.mock.calls[0][0];
    expect(call.challenge).toBe(
      `v1|register|${CHALLENGE}|app.dominevo.viewer|hub-0000001|${TOKEN}`,
    );
    expect(call.bundleIdentifier).toBe('app.dominevo.viewer');
    expect(call.teamIdentifier).toBe('TEAM123456');
  });

  it('consumes the challenge: replaying it is refused', async () => {
    const { service, verifier } = build();
    await service.register(registerDto(), 'ip');
    await expect(
      service.register(registerDto({ keyId: 'b3RoZXI=' }), 'ip'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(verifier.verifyAttestation).toHaveBeenCalledTimes(1);
  });

  it('refuses an appId outside the allow-list', async () => {
    const { service, verifier } = build({ appAllowed: false });
    await expect(service.register(registerDto(), 'ip')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(verifier.verifyAttestation).not.toHaveBeenCalled();
  });

  it('refuses registration from a blocked hub', async () => {
    const { service, hubs } = build();
    await hubs.save({ hubId: 'hub-0000001', blocked: true } as RelayHub);
    await expect(service.register(registerDto(), 'ip')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('refuses a second device for the same attest key', async () => {
    const { service, devices } = build();
    await devices.save(makeDevice({ attestKeyId: 'a2V5LTE=' }));
    await expect(service.register(registerDto(), 'ip')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('emits a registered event with the credential prefix only', async () => {
    const { service, events } = build();
    const res = await service.register(registerDto(), 'ip');
    expect(events.trackRelayDeviceRegistered).toHaveBeenCalledTimes(1);
    const [, info] = events.trackRelayDeviceRegistered.mock.calls[0];
    expect(info).toEqual({
      appId: 'app.dominevo.viewer',
      platform: 'ios',
      environment: 'production',
      hubId: 'hub-0000001',
      credentialPrefix: res.sendCredential.slice(0, 10),
    });
    const dump = JSON.stringify(events.trackRelayDeviceRegistered.mock.calls);
    expect(dump).not.toContain(res.sendCredential);
    expect(dump).not.toContain(TOKEN);
  });

  it('does not fail the registration when the event write fails', async () => {
    const { service, events, devices } = build();
    events.trackRelayDeviceRegistered.mockRejectedValueOnce(new Error('db'));
    await expect(service.register(registerDto(), 'ip')).resolves.toBeDefined();
    expect(devices.rows).toHaveLength(1);
  });
});

describe('RelayDevicesService assertions and revoke', () => {
  const ctx = (over = {}) => ({
    method: 'PATCH',
    path: '/api/v1/relay/devices/x',
    rawBody: Buffer.from('{"apnsToken":"x"}'),
    challenge: CHALLENGE,
    assertion: 'YXNzZXJ0',
    ...over,
  });

  it('PATCH with a valid assertion updates the token and emits an update', async () => {
    const { service, devices, events, verifier } = build();
    const device = await devices.save(makeDevice());
    const newToken = 'cd'.repeat(32);
    await service.updateToken(device.id, { apnsToken: newToken }, ctx());
    expect(devices.rows[0].apnsToken).toBe(newToken);
    expect(devices.rows[0].attestCounter).toBe(1);
    const call = verifier.verifyAssertion.mock.calls[0][0];
    expect(call.payload).toMatch(
      new RegExp(
        `^v1\\|assert\\|PATCH\\|/api/v1/relay/devices/x\\|${CHALLENGE}\\|[0-9a-f]{64}$`,
      ),
    );
    expect(call.signCount).toBe(0);
    const [, info] = events.trackRelayDeviceUpdated.mock.calls[0];
    expect(info.changed).toEqual(['token']);
    expect(JSON.stringify(info)).not.toContain(newToken);
  });

  it('refuses a bad assertion and leaves the device untouched', async () => {
    const { service, devices, verifier } = build();
    const device = await devices.save(makeDevice());
    verifier.verifyAssertion.mockRejectedValueOnce(
      new Error('invalid signature'),
    );
    await expect(
      service.updateToken(device.id, { apnsToken: 'cd'.repeat(32) }, ctx()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(devices.rows[0].apnsToken).toBe(device.apnsToken);
    expect(devices.rows[0].attestCounter).toBe(0);
  });

  it('PATCH sets the voip token, and null withdraws it', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice());
    const voip = 'ef'.repeat(32);
    await service.updateToken(device.id, { voipToken: voip }, ctx());
    expect(devices.rows[0].voipToken).toBe(voip);
    expect(devices.rows[0].apnsToken).toBe(device.apnsToken);
    await service.updateToken(
      device.id,
      { voipToken: null },
      ctx({ challenge: 'B'.repeat(43) }),
    );
    expect(devices.rows[0].voipToken).toBeNull();
    expect(devices.rows[0].apnsToken).toBe(device.apnsToken);
  });

  it('PATCH sets the push-to-talk and watch tokens, and null withdraws each alone', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice());
    const ptt = 'cd'.repeat(32);
    const watch = 'ef'.repeat(32);
    await service.updateToken(
      device.id,
      { pushToTalkToken: ptt, watchVoipToken: watch },
      ctx(),
    );
    expect(devices.rows[0].pushToTalkToken).toBe(ptt);
    expect(devices.rows[0].watchVoipToken).toBe(watch);
    expect(devices.rows[0].apnsToken).toBe(device.apnsToken);
    await service.updateToken(
      device.id,
      { pushToTalkToken: null },
      ctx({ challenge: 'B'.repeat(43) }),
    );
    expect(devices.rows[0].pushToTalkToken).toBeNull();
    expect(devices.rows[0].watchVoipToken).toBe(watch);
  });

  it('PATCH sets the widget token, null withdraws it, and the siblings stay', async () => {
    const { service, devices } = build();
    const watch = 'ef'.repeat(32);
    const device = await devices.save(makeDevice({ watchVoipToken: watch }));
    const widget = '9a'.repeat(32);
    await service.updateToken(device.id, { widgetToken: widget }, ctx());
    expect(devices.rows[0].widgetToken).toBe(widget);
    expect(devices.rows[0].watchVoipToken).toBe(watch);
    expect(devices.rows[0].apnsToken).toBe(device.apnsToken);
    await service.updateToken(
      device.id,
      { widgetToken: null },
      ctx({ challenge: 'B'.repeat(43) }),
    );
    expect(devices.rows[0].widgetToken).toBeNull();
    expect(devices.rows[0].watchVoipToken).toBe(watch);
  });

  describe('Live Activity tokens (planning#1596)', () => {
    const START = 'a1'.repeat(80);
    const UPDATE = 'b2'.repeat(80);
    const ACTIVITY = 'c'.repeat(43);

    it('stores the push-to-start token beside the others; withdrawing it forgets the activities', async () => {
      const { service, devices, activityRows } = build();
      const device = await devices.save(makeDevice({ widgetToken: 'ab' }));
      await service.updateToken(
        device.id,
        { liveActivityStartToken: START },
        ctx(),
      );
      expect(devices.rows[0]).toMatchObject({
        liveActivityStartToken: START,
        widgetToken: 'ab',
      });
      await service.setActivityToken(
        device.id,
        ACTIVITY,
        UPDATE,
        ctx({ challenge: 'B'.repeat(43) }),
      );
      expect(activityRows.rows).toMatchObject([
        { deviceId: device.id, activityId: ACTIVITY, token: UPDATE },
      ]);
      await service.updateToken(
        device.id,
        { liveActivityStartToken: null },
        ctx({ challenge: 'D'.repeat(43) }),
      );
      expect(devices.rows[0].liveActivityStartToken).toBeNull();
      expect(activityRows.rows).toEqual([]);
    });

    it('takes a token and an end only with an assertion, a well formed id and a live registration', async () => {
      const { service, devices, activityRows } = build();
      const device = await devices.save(makeDevice());
      await expect(
        service.setActivityToken(
          device.id,
          ACTIVITY,
          UPDATE,
          ctx({ assertion: undefined }),
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        service.setActivityToken(device.id, '../x', UPDATE, ctx()),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(activityRows.rows).toEqual([]);
      devices.rows[0].status = 'revoked';
      await expect(
        service.dropActivity(device.id, ACTIVITY, ctx()),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('drops the activity the phone says is over, and all of them on a revoke', async () => {
      const { service, devices, activityRows, activities } = build();
      const device = await devices.save(
        makeDevice({ liveActivityStartToken: START }),
      );
      await activities.setToken(device.id, ACTIVITY, UPDATE);
      await activities.setToken(device.id, 'd'.repeat(43), UPDATE);
      await service.dropActivity(device.id, ACTIVITY, ctx());
      expect(activityRows.rows.map((r) => r.activityId)).toEqual([
        'd'.repeat(43),
      ]);
      await service.markRevoked(device, 'hub');
      expect(activityRows.rows).toEqual([]);
      expect(devices.rows[0].liveActivityStartToken).toBeNull();
    });
  });

  it('PATCH can carry just the appVersion', async () => {
    const { service, devices, verifier } = build();
    const device = await devices.save(makeDevice());
    await service.updateToken(device.id, { appVersion: '2.0.0' }, ctx());
    expect(verifier.verifyAssertion).toHaveBeenCalled();
    expect(devices.rows[0].appVersion).toBe('2.0.0');
    expect(devices.rows[0].apnsToken).toBe(device.apnsToken);
  });

  it('PATCH with neither token is a 400 and verifies nothing', async () => {
    const { service, devices, verifier } = build();
    const device = await devices.save(makeDevice());
    await expect(
      service.updateToken(device.id, {}, ctx()),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(verifier.verifyAssertion).not.toHaveBeenCalled();
  });

  it('refuses an assertion without a live challenge', async () => {
    const { service, devices, verifier } = build();
    const device = await devices.save(makeDevice());
    await expect(
      service.updateToken(
        device.id,
        { apnsToken: 'cd'.repeat(32) },
        ctx({ challenge: 'C'.repeat(43) }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(verifier.verifyAssertion).not.toHaveBeenCalled();
  });

  it('loses a counter race: a replayed assertion is refused', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice({ attestCounter: 0 }));
    // another request advanced the counter between the read and the update
    const stale = { ...device };
    jest.spyOn(devices, 'findOne').mockResolvedValueOnce(stale as RelayDevice);
    devices.rows[0].attestCounter = 5;
    await expect(
      service.updateToken(device.id, { apnsToken: 'cd'.repeat(32) }, ctx()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rotates the credential: the old hash stops matching, the event has only the new prefix', async () => {
    const { service, devices, events } = build();
    const device = await devices.save(
      makeDevice({ credentialHash: hashRelayCredential('rdc_old') }),
    );
    const res = await service.rotateCredential(
      device.id,
      ctx({ method: 'POST' }),
    );
    expect(devices.rows[0].credentialHash).toBe(
      hashRelayCredential(res.sendCredential),
    );
    expect(devices.rows[0].credentialHash).not.toBe(
      hashRelayCredential('rdc_old'),
    );
    const [, info] = events.trackRelayDeviceUpdated.mock.calls[0];
    expect(info.changed).toEqual(['credential']);
    expect(JSON.stringify(info)).not.toContain(res.sendCredential);
  });

  it('revokes with the device credential (hub) and wipes the token', async () => {
    const { service, devices, events } = build();
    const credential = 'rdc_' + 'x'.repeat(43);
    const device = await devices.save(
      makeDevice({ credentialHash: hashRelayCredential(credential) }),
    );
    await service.revoke(device.id, {
      method: 'DELETE',
      path: '/p',
      bearer: credential,
    });
    expect(devices.rows[0].status).toBe('revoked');
    expect(devices.rows[0].apnsToken).toBe('');
    const [, info] = events.trackRelayDeviceRevoked.mock.calls[0];
    expect(info.by).toBe('hub');
  });

  it('refuses revoke with another device credential', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice());
    await expect(
      service.revoke(device.id, {
        method: 'DELETE',
        path: '/p',
        bearer: 'rdc_' + 'y'.repeat(43),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(devices.rows[0].status).toBe('active');
  });

  it('revokes with an assertion (app); a wrong credential on a revoked device is still refused', async () => {
    const { service, devices, events } = build();
    const device = await devices.save(makeDevice());
    await service.revoke(device.id, ctx({ method: 'DELETE' }));
    expect(events.trackRelayDeviceRevoked.mock.calls[0][1].by).toBe('app');
    const again = await service
      .revoke(device.id, {
        method: 'DELETE',
        path: '/p',
        bearer: 'rdc_' + 'z'.repeat(43),
      })
      .catch((e) => e);
    // revoked device + wrong credential is still refused, never a silent success
    expect(again).toBeInstanceOf(UnauthorizedException);
    expect(events.trackRelayDeviceRevoked).toHaveBeenCalledTimes(1);
  });

  it('a revoked device cannot be updated or rotated', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice({ status: 'revoked' }));
    await expect(
      service.updateToken(device.id, { apnsToken: 'cd'.repeat(32) }, ctx()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.rotateCredential(device.id, ctx({ method: 'POST' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a gone device is reactivated by a new token through an assertion', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice({ status: 'gone' }));
    await service.updateToken(device.id, { apnsToken: 'cd'.repeat(32) }, ctx());
    expect(devices.rows[0].status).toBe('active');
  });

  it('a voipToken-only PATCH does not revive a gone device', async () => {
    const { service, devices } = build();
    const device = await devices.save(makeDevice({ status: 'gone' }));
    await service.updateToken(device.id, { voipToken: 'ef'.repeat(32) }, ctx());
    expect(devices.rows[0].status).toBe('gone');
    expect(devices.rows[0].voipToken).toBe('ef'.repeat(32));
  });

  it('markGone records the APNs-gone event with the prefix only', async () => {
    const { service, devices, events } = build();
    const device = await devices.save(makeDevice());
    await service.markGone(device);
    expect(devices.rows[0].status).toBe('gone');
    const [, info] = events.trackRelayDeviceGone.mock.calls[0];
    expect(info.by).toBe('apns-gone');
    expect(JSON.stringify(info)).not.toContain(device.apnsToken);
  });
});

describe('RelayDevicesService.purgeRevokedDevices', () => {
  const NOW = new Date('2026-12-23T12:00:00Z');
  const daysAgo = (days: number) =>
    new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
  let seq = 0;
  const row = (over: Partial<RelayDevice>) => {
    seq += 1;
    return makeDevice({
      id: `22222222-2222-4222-8222-${String(seq).padStart(12, '0')}`,
      attestKeyId: `key-${seq}`,
      credentialHash: `hash-${seq}`,
      ...over,
    });
  };

  it('deletes only devices revoked more than 30 days ago', async () => {
    const { service, devices, events } = build();
    const old = row({ status: 'revoked', revokedAt: daysAgo(31) });
    const keep = [
      row({ status: 'revoked', revokedAt: daysAgo(29) }),
      row({ status: 'active' }),
      // APNs dropped the token: `gone` carries a date too and is never deleted.
      row({ status: 'gone', revokedAt: daysAgo(90) }),
      // Gone, then revived by a fresh token: active again, the old date stays on the row.
      row({ status: 'active', revokedAt: daysAgo(90) }),
      // Revoked with no date: its age is unknown, so it is not old.
      row({ status: 'revoked', revokedAt: null }),
    ];
    devices.rows = [old, ...keep];

    const result = await service.purgeRevokedDevices(NOW);

    expect(result).toMatchObject({ deleted: 1, undated: 1 });
    expect(devices.rows.map((d) => d.id)).toEqual(keep.map((d) => d.id));
    // No event is written: the per-day event counts are history and stay as they were.
    for (const track of Object.values(events)) {
      expect(track).not.toHaveBeenCalled();
    }
  });

  it('keeps a device revoked exactly 30 days ago and deletes it a moment later', async () => {
    const { service, devices } = build();
    devices.rows = [row({ status: 'revoked', revokedAt: daysAgo(30) })];
    expect((await service.purgeRevokedDevices(NOW)).deleted).toBe(0);
    expect(
      (await service.purgeRevokedDevices(new Date(NOW.getTime() + 1))).deleted,
    ).toBe(1);
  });

  it('works in bounded batches and leaves the rest for the next run', async () => {
    const { service, devices } = build();
    devices.rows = Array.from({ length: 5 }, () =>
      row({ status: 'revoked', revokedAt: daysAgo(40) }),
    );
    const find = jest.spyOn(devices, 'find');

    const first = await service.purgeRevokedDevices(NOW, {
      batchSize: 2,
      maxBatches: 2,
    });

    expect(first.deleted).toBe(4);
    expect(devices.rows).toHaveLength(1);
    expect(find).toHaveBeenCalledTimes(2);
    expect(find.mock.calls[0][0]).toMatchObject({ take: 2 });
    const second = await service.purgeRevokedDevices(NOW, {
      batchSize: 2,
      maxBatches: 2,
    });
    expect(second.deleted).toBe(1);
  });

  it('a deleted device is unknown afterwards: revoke, update and rotate answer 404', async () => {
    const { service, devices } = build();
    const gone = row({ status: 'revoked', revokedAt: daysAgo(45) });
    devices.rows = [gone];
    await service.purgeRevokedDevices(NOW);

    const ctx = {
      method: 'DELETE',
      path: `/api/v1/relay/devices/${gone.id}`,
      challenge: CHALLENGE,
      assertion: 'YXNzZXJ0',
    };
    // The hub's retried revoke: 404 is a final answer for its client.
    await expect(
      service.revoke(gone.id, { ...ctx, bearer: 'rdc_whatever' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.updateToken(gone.id, { apnsToken: TOKEN }, ctx),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.rotateCredential(gone.id, ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('a blocked hub stays blocked when its last device is deleted', async () => {
    const { service, devices, hubs } = build();
    hubs.rows.push({ hubId: 'hub-0000001', blocked: true } as RelayHub);
    devices.rows = [row({ status: 'revoked', revokedAt: daysAgo(45) })];

    await service.purgeRevokedDevices(NOW);

    expect(devices.rows).toHaveLength(0);
    expect(hubs.rows).toHaveLength(1);
    await expect(
      service.register(registerDto(), '1.2.3.4'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
