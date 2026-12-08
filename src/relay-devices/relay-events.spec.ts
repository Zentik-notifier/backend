import { EventType } from '../entities/event.entity';
import { EventTrackingService } from '../events/event-tracking.service';

describe('relay device events', () => {
  const build = () => {
    const createEvent = jest.fn(async (e: unknown) => e);
    return {
      createEvent,
      service: new EventTrackingService({ createEvent } as any),
    };
  };

  it('maps each lifecycle step to its own event type', async () => {
    const { createEvent, service } = build();
    const info = {
      appId: 'a.b.c',
      platform: 'ios',
      environment: 'production',
      hubId: 'h',
      credentialPrefix: 'rdc_abcdef',
    };
    await service.trackRelayDeviceRegistered('1', info);
    await service.trackRelayDeviceUpdated('1', info);
    await service.trackRelayDeviceRevoked('1', info);
    await service.trackRelayDeviceGone('1', info);
    expect(createEvent.mock.calls.map((c: any) => c[0].type)).toEqual([
      EventType.RELAY_DEVICE_REGISTERED,
      EventType.RELAY_DEVICE_UPDATED,
      EventType.RELAY_DEVICE_REVOKED,
      EventType.RELAY_DEVICE_GONE,
    ]);
  });

  it('stores only whitelisted keys even if a caller passes a token or credential', async () => {
    const { createEvent, service } = build();
    const leaky: any = {
      appId: 'a.b.c',
      platform: 'ios',
      environment: 'production',
      hubId: 'h',
      credentialPrefix: 'rdc_abcdef',
      by: 'hub',
      apnsToken: 'ab'.repeat(32),
      sendCredential: 'rdc_full_secret',
      credentialHash: 'deadbeef',
    };
    await service.trackRelayDeviceRevoked('1', leaky);
    const stored = (createEvent.mock.calls[0] as any)[0];
    expect(stored.objectId).toBe('1');
    expect(Object.keys(stored.additionalInfo).sort()).toEqual(
      [
        'appId',
        'by',
        'credentialPrefix',
        'environment',
        'hubId',
        'platform',
      ].sort(),
    );
    const dump = JSON.stringify(stored);
    expect(dump).not.toContain('rdc_full_secret');
    expect(dump).not.toContain('ab'.repeat(32));
    expect(dump).not.toContain('deadbeef');
  });
});
