import { Test, TestingModule } from '@nestjs/testing';
import { AccessTokenService } from '../auth/access-token.service';
import { BucketsService } from './buckets.service';
import {
  DEFAULT_BUCKET_NAME,
  DEFAULT_TOKEN_NAME,
  DefaultBucketListener,
} from './default-bucket.listener';

describe('DefaultBucketListener', () => {
  let listener: DefaultBucketListener;
  const bucketsService = { findAll: jest.fn(), create: jest.fn() };
  const accessTokenService = { createAccessTokenForBucket: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DefaultBucketListener,
        { provide: BucketsService, useValue: bucketsService },
        { provide: AccessTokenService, useValue: accessTokenService },
      ],
    }).compile();
    listener = module.get(DefaultBucketListener);
  });

  it('creates the default bucket and a token scoped to it', async () => {
    bucketsService.findAll.mockResolvedValue([]);
    bucketsService.create.mockResolvedValue({ id: 'bucket-1' });

    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(bucketsService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ name: DEFAULT_BUCKET_NAME }),
    );
    expect(accessTokenService.createAccessTokenForBucket).toHaveBeenCalledWith(
      'user-1',
      'bucket-1',
      DEFAULT_TOKEN_NAME,
    );
  });

  it('is skipped when the user already has buckets', async () => {
    bucketsService.findAll.mockResolvedValue([{ id: 'existing' }]);

    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(bucketsService.create).not.toHaveBeenCalled();
    expect(
      accessTokenService.createAccessTokenForBucket,
    ).not.toHaveBeenCalled();
  });

  it('is idempotent: a second event creates nothing more', async () => {
    const owned: Array<{ id: string }> = [];
    bucketsService.findAll.mockImplementation(async () => [...owned]);
    bucketsService.create.mockImplementation(async () => {
      owned.push({ id: 'bucket-1' });
      return { id: 'bucket-1' };
    });

    await listener.handleUserRegistered({ userId: 'user-1' });
    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(bucketsService.create).toHaveBeenCalledTimes(1);
    expect(accessTokenService.createAccessTokenForBucket).toHaveBeenCalledTimes(
      1,
    );
  });
});
