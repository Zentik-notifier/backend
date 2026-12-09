import { NotFoundException } from '@nestjs/common';
import {
  CLIENT_METRICS_MAX_PER_HOUR,
  CLIENT_METRICS_WINDOW_MS,
  ClientMetricsService,
} from './client-metrics.service';

describe('ClientMetricsService', () => {
  const usersService = { findDeviceByUserToken: jest.fn() };
  let service: ClientMetricsService;
  const input = { kind: 'sync', durationMs: 10 };

  beforeEach(() => {
    jest.resetAllMocks();
    service = new ClientMetricsService(usersService as any);
  });

  it('accepts up to 60 reports per device per hour, then refuses', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < CLIENT_METRICS_MAX_PER_HOUR; i++) {
      expect(service.report('u', 'dev-1', input, t0 + i)).toBe(true);
    }
    expect(service.report('u', 'dev-1', input, t0 + 100)).toBe(false);
  });

  it('counts per device, not globally', () => {
    for (let i = 0; i < CLIENT_METRICS_MAX_PER_HOUR; i++) {
      service.report('u', 'dev-1', input, 1000);
    }
    expect(service.report('u', 'dev-1', input, 1000)).toBe(false);
    expect(service.report('u', 'dev-2', input, 1000)).toBe(true);
  });

  it('accepts again once the window has passed', () => {
    for (let i = 0; i < CLIENT_METRICS_MAX_PER_HOUR; i++) {
      service.report('u', 'dev-1', input, 1000);
    }
    expect(
      service.report('u', 'dev-1', input, 1000 + CLIENT_METRICS_WINDOW_MS),
    ).toBe(true);
  });

  it('resolves the device from the token', async () => {
    usersService.findDeviceByUserToken.mockResolvedValue({ id: 'dev-1' });
    await expect(service.reportForDeviceToken('u', 'tok', input)).resolves.toBe(
      true,
    );
    expect(usersService.findDeviceByUserToken).toHaveBeenCalledWith('u', 'tok');
  });

  it('rejects an unknown device', async () => {
    usersService.findDeviceByUserToken.mockResolvedValue(null);
    await expect(
      service.reportForDeviceToken('u', 'tok', input),
    ).rejects.toThrow(NotFoundException);
  });
});
