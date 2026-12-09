import { Test, TestingModule } from '@nestjs/testing';
import { AccessTokenService } from '../auth/access-token.service';
import { BucketsService } from './buckets.service';
import {
  DEFAULT_BUCKET_DESCRIPTION,
  DEFAULT_BUCKET_NAME,
  DEFAULT_TOKEN_NAME,
  DefaultBucketListener,
} from './default-bucket.listener';

describe('DefaultBucketListener', () => {
  let listener: DefaultBucketListener;
  const bucketsService = {
    findAll: jest.fn(),
    findOwnedOrShared: jest.fn(),
    create: jest.fn(),
    remove: jest.fn(),
  };
  const accessTokenService = {
    createAccessTokenForBucket: jest.fn(),
    getUserAccessTokens: jest.fn(),
  };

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
    bucketsService.findOwnedOrShared.mockResolvedValue([]);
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
    bucketsService.findOwnedOrShared.mockResolvedValue([{ id: 'existing' }]);

    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(bucketsService.create).not.toHaveBeenCalled();
    expect(
      accessTokenService.createAccessTokenForBucket,
    ).not.toHaveBeenCalled();
  });

  it('still creates the default bucket when a public bucket exists on the server', async () => {
    // findAll also returns PUBLIC and admin-visible buckets; only owned or
    // shared ones may count as "already has buckets".
    bucketsService.findAll.mockResolvedValue([
      { id: 'public-zentik', isPublic: true, user: { id: 'someone-else' } },
    ]);
    bucketsService.findOwnedOrShared.mockResolvedValue([]);
    bucketsService.create.mockResolvedValue({ id: 'bucket-1' });

    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(bucketsService.create).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: a second event creates nothing more', async () => {
    const owned: Array<{ id: string }> = [];
    bucketsService.findOwnedOrShared.mockImplementation(async () => [...owned]);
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

  it('rolls the bucket back when the token cannot be created', async () => {
    bucketsService.findOwnedOrShared.mockResolvedValue([]);
    bucketsService.create.mockResolvedValue({ id: 'bucket-1' });
    accessTokenService.createAccessTokenForBucket.mockRejectedValue(
      new Error('token failed'),
    );

    await expect(
      listener.handleUserRegistered({ userId: 'user-1' }),
    ).rejects.toThrow('token failed');
    expect(bucketsService.remove).toHaveBeenCalledWith('bucket-1', 'user-1');
  });

  const ownDefault = {
    id: 'bucket-1',
    user: { id: 'user-1' },
    name: DEFAULT_BUCKET_NAME,
    description: DEFAULT_BUCKET_DESCRIPTION,
  };

  it('repairs a default bucket that has no onboarding token', async () => {
    bucketsService.findOwnedOrShared.mockResolvedValue([ownDefault]);
    accessTokenService.getUserAccessTokens.mockResolvedValue([
      { scopes: ['message-bucket-creation:other'] },
    ]);

    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(bucketsService.create).not.toHaveBeenCalled();
    expect(accessTokenService.createAccessTokenForBucket).toHaveBeenCalledWith(
      'user-1',
      'bucket-1',
      DEFAULT_TOKEN_NAME,
    );
  });

  it('does nothing when the default bucket already has its token', async () => {
    bucketsService.findOwnedOrShared.mockResolvedValue([ownDefault]);
    accessTokenService.getUserAccessTokens.mockResolvedValue([
      { scopes: ['message-bucket-creation:bucket-1'] },
    ]);

    await listener.handleUserRegistered({ userId: 'user-1' });

    expect(
      accessTokenService.createAccessTokenForBucket,
    ).not.toHaveBeenCalled();
  });
});
