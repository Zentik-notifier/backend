import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { Bucket } from '../../entities/bucket.entity';
import { User } from '../../entities/user.entity';
import { SensitiveFieldsSerializerInterceptor } from './sensitive-fields-serializer.interceptor';

const SENSITIVE = [
  'password',
  'resetToken',
  'resetTokenRequestedAt',
  'emailConfirmationToken',
  'emailConfirmationTokenRequestedAt',
];

describe('SensitiveFieldsSerializerInterceptor', () => {
  const interceptor = new SensitiveFieldsSerializerInterceptor(new Reflector());

  const buildOwner = (): User =>
    Object.assign(new User(), {
      id: 'user-1',
      email: 'a@b.c',
      username: 'a',
      password: '$2b$10$hash',
      resetToken: 'reset',
      resetTokenRequestedAt: new Date(),
      emailConfirmationToken: 'confirm',
      emailConfirmationTokenRequestedAt: new Date(),
    });

  const run = async (type: string, payload: unknown) => {
    const context = {
      getType: () => type,
      getHandler: () => () => undefined,
      getClass: () => class {},
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => of(payload) };
    return lastValueFrom(interceptor.intercept(context, next));
  };

  it('strips password and token fields from users nested in a bucket list (REST)', async () => {
    const bucket = Object.assign(new Bucket(), {
      id: 'b1',
      name: 'n',
      user: buildOwner(),
    });

    const [out] = (await run('http', [bucket])) as Array<{
      user: Record<string, unknown>;
    }>;

    for (const field of SENSITIVE) {
      expect(out.user).not.toHaveProperty(field);
    }
    expect(out.user).toMatchObject({ id: 'user-1', email: 'a@b.c' });
  });

  it('leaves non-http (GraphQL) results untouched', async () => {
    const owner = buildOwner();
    expect(await run('graphql', owner)).toBe(owner);
  });

  it('keeps the secrets on the entity itself so login and reset flows still work', () => {
    const owner = buildOwner();
    expect(owner.password).toBe('$2b$10$hash');
    expect(owner.resetToken).toBe('reset');
  });
});
