import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { configureBodyParsers } from '../common/body-parser.config';
import { RelayDevicesController } from './relay-devices.controller';
import { RelayDevicesService } from './relay-devices.service';
import { RelayFeatureGuard } from './relay-feature.guard';
import { RelayPushService } from './relay-push.service';
import { ThrottlerModule } from '@nestjs/throttler';

async function boot(enabled: boolean) {
  const relay = {
    isEnabled: jest.fn(async () => enabled),
    createChallenge: jest.fn(async () => ({ challenge: 'c', expiresAt: 'e' })),
    register: jest.fn(),
    updateToken: jest.fn(),
    rotateCredential: jest.fn(),
    revoke: jest.fn(),
    setActivityToken: jest.fn(async () => ({ status: 'active' })),
    dropActivity: jest.fn(async () => ({ status: 'dropped' })),
  };
  const push = { push: jest.fn(async () => ({ status: 'sent' })) };
  const moduleRef = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 1000 }])],
    controllers: [RelayDevicesController],
    providers: [
      RelayFeatureGuard,
      { provide: RelayDevicesService, useValue: relay },
      { provide: RelayPushService, useValue: push },
    ],
  }).compile();
  const app: INestApplication = moduleRef.createNestApplication();
  // the exact wiring main.ts uses; no injected rawBody
  configureBodyParsers(app);
  await app.init();
  return { app, relay, push };
}

const ID = '11111111-1111-4111-8111-111111111111';

describe('RelayDevicesController feature flag', () => {
  const routes: Array<[string, string]> = [
    ['post', '/relay/challenge'],
    ['post', '/relay/devices'],
    ['patch', `/relay/devices/${ID}`],
    ['post', `/relay/devices/${ID}/credential`],
    ['delete', `/relay/devices/${ID}`],
    ['put', `/relay/devices/${ID}/activities/${'a'.repeat(43)}`],
    ['delete', `/relay/devices/${ID}/activities/${'a'.repeat(43)}`],
    ['post', '/relay/push'],
  ];

  it.each(routes)(
    'flag off: %s %s is a 404 and reaches no service',
    async (method, path) => {
      const { app, relay, push } = await boot(false);
      await (request(app.getHttpServer()) as any)
        [method](path)
        .send({})
        .expect(404);
      expect(relay.createChallenge).not.toHaveBeenCalled();
      expect(relay.register).not.toHaveBeenCalled();
      expect(push.push).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it('flag on: the challenge endpoint answers', async () => {
    const { app } = await boot(true);
    const res = await request(app.getHttpServer())
      .post('/relay/challenge')
      .send({})
      .expect(200);
    expect(res.body).toEqual({ challenge: 'c', expiresAt: 'e' });
    await app.close();
  });

  it('flag on: push without a bearer credential is a 401, with one it reaches the service', async () => {
    const { app, push } = await boot(true);
    const body = { payload: { e: 'x' } };
    await request(app.getHttpServer())
      .post('/relay/push')
      .send(body)
      .expect(401);
    const credential = 'rdc_' + 'a'.repeat(43);
    await request(app.getHttpServer())
      .post('/relay/push')
      .set('Authorization', `Bearer ${credential}`)
      .send(body)
      .expect(200);
    expect(push.push).toHaveBeenCalledWith(
      credential,
      expect.objectContaining(body),
    );
    await app.close();
  });

  it('flag on: an activity token and its end reach the service with the signed path and body', async () => {
    const { app, relay } = await boot(true);
    const activity = 'a'.repeat(43);
    const path = `/relay/devices/${ID}/activities/${activity}`;
    const body = JSON.stringify({ token: 'ab'.repeat(32) });
    await request(app.getHttpServer())
      .put(path)
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(200);
    expect(relay.setActivityToken).toHaveBeenCalledWith(
      ID,
      activity,
      'ab'.repeat(32),
      expect.objectContaining({
        method: 'PUT',
        path,
        rawBody: Buffer.from(body),
      }),
    );
    await request(app.getHttpServer()).delete(path).expect(200);
    expect(relay.dropActivity).toHaveBeenCalledWith(
      ID,
      activity,
      expect.objectContaining({ method: 'DELETE', path }),
    );
    await app.close();
  });

  it('flag on: assertion routes pass the raw body, headers and path to the service', async () => {
    const { app, relay } = await boot(true);
    relay.updateToken.mockResolvedValue({ status: 'active' });
    await request(app.getHttpServer())
      .patch(`/relay/devices/${ID}`)
      .set('X-Relay-Challenge', 'chal')
      .set('X-Relay-Assertion', 'YXNz')
      .set('Content-Type', 'application/json')
      .send('{"apnsToken":"' + 'ab'.repeat(32) + '"}')
      .expect(200);
    const [id, patch, ctx] = relay.updateToken.mock.calls[0];
    expect(id).toBe(ID);
    expect(patch).toEqual({ apnsToken: 'ab'.repeat(32), voipToken: undefined });
    expect(ctx).toMatchObject({
      method: 'PATCH',
      path: `/relay/devices/${ID}`,
      challenge: 'chal',
      assertion: 'YXNz',
    });
    expect(ctx.rawBody?.toString()).toBe(
      '{"apnsToken":"' + 'ab'.repeat(32) + '"}',
    );
    await app.close();
  });
});
