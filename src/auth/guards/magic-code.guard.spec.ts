import { ExecutionContext } from '@nestjs/common';
const express = require('express');
import { Repository } from 'typeorm';
import { UserBucket } from '../../entities/user-bucket.entity';
import { AccessTokenService } from '../access-token.service';
import { MagicCodeGuard } from './magic-code.guard';

describe('MagicCodeGuard (REST query under Express 5)', () => {
  const buildGuard = () => {
    const repo = {
      findOne: jest.fn().mockResolvedValue({
        userId: 'owner-1',
        bucket: { id: 'bucket-uuid-1' },
      }),
    } as unknown as Repository<UserBucket>;
    return new MagicCodeGuard(repo, {} as AccessTokenService);
  };

  // A real Express 5 request: `query` is a getter re-parsed on each access
  const buildContext = (url: string) => {
    const app = express();
    const request: any = Object.create(app.request);
    request.url = url;
    request.app = app;
    request.headers = {};
    request.body = {};
    request.params = {};
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return { context, request };
  };

  it('exposes the resolved bucketId (and no magicCode) to the handler via request.query', async () => {
    const { context, request } = buildContext(
      '/transform?parser=X&magicCode=abcdef12',
    );

    await expect(buildGuard().canActivate(context)).resolves.toBe(true);

    expect(request.query.bucketId).toBe('bucket-uuid-1');
    expect(request.query.magicCode).toBeUndefined();
    expect(request.query.parser).toBe('X');
    expect(request.user).toEqual({ id: 'owner-1' });
  });

  it('resolves a magic code passed as bucketId in the query', async () => {
    const { context, request } = buildContext('/transform?bucketId=abcdef12');

    await buildGuard().canActivate(context);

    expect(request.query.bucketId).toBe('bucket-uuid-1');
  });
});
