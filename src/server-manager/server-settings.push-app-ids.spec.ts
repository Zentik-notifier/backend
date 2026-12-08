import { ServerSettingType } from '../entities/server-setting.entity';
import { ServerSettingsService } from './server-settings.service';

describe('ServerSettingsService push app ids', () => {
  const build = (values: Record<string, string | undefined>) => {
    const service = new (ServerSettingsService as any)({}, {});
    jest
      .spyOn(service, 'getStringValue')
      .mockImplementation(async (t: ServerSettingType) => values[t] ?? null);
    return service as ServerSettingsService;
  };

  it('accepts the Zentik bundle when ApnBundleId is unset', async () => {
    const s = build({});
    expect(await s.isAllowedPushAppId('com.apocaliss92.zentik')).toBe(true);
    expect(await s.getEffectiveApnBundleId()).toBe('com.apocaliss92.zentik');
  });

  it('accepts the Zentik bundles even when ApnBundleId differs', async () => {
    const s = build({ ApnBundleId: 'com.other.app' });
    expect(await s.isAllowedPushAppId('com.apocaliss92.zentik')).toBe(true);
    expect(await s.isAllowedPushAppId('com.apocaliss92.zentik.dev')).toBe(true);
    expect(await s.isAllowedPushAppId('com.other.app')).toBe(true);
  });

  it('accepts listed app ids and refuses others', async () => {
    const s = build({
      PushAllowedAppIds: 'app.dominevo.viewer, app.dominevo.viewer.dev',
    });
    expect(await s.isAllowedPushAppId('app.dominevo.viewer.dev')).toBe(true);
    expect(await s.isAllowedPushAppId('com.evil.app')).toBe(false);
  });
});
