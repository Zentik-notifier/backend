import { Logger } from '@nestjs/common';
import { RelayDeviceRetentionScheduler } from './relay-device-retention.scheduler';

describe('RelayDeviceRetentionScheduler', () => {
  afterEach(() => jest.restoreAllMocks());

  it('logs one line with the number of deleted devices', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const relay = {
      purgeRevokedDevices: jest.fn(async () => ({ deleted: 7, undated: 0 })),
    };

    await new RelayDeviceRetentionScheduler(relay as any).cleanup();

    expect(relay.purgeRevokedDevices).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('deleted 7');
  });

  it('names revoked rows without a date, which it never deletes', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const relay = {
      purgeRevokedDevices: jest.fn(async () => ({ deleted: 0, undated: 3 })),
    };

    await new RelayDeviceRetentionScheduler(relay as any).cleanup();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('3 revoked without a date');
  });

  it('logs a failure and does not throw: the next run retries', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const relay = {
      purgeRevokedDevices: jest.fn(async () => {
        throw new Error('db down');
      }),
    };

    await expect(
      new RelayDeviceRetentionScheduler(relay as any).cleanup(),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('db down');
  });
});
