import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AdminOnlyGuard } from '../auth/guards/admin-only.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RelayAdminController } from './relay-admin.controller';
import { RelayAdminService } from './relay-admin.service';

const ID = '11111111-1111-4111-8111-111111111111';

async function boot() {
  const admin = {
    getDevice: jest.fn(async (id: string) => ({ id })),
    listHubs: jest.fn(async () => []),
  };
  const allow = { canActivate: () => true };
  const moduleRef = await Test.createTestingModule({
    controllers: [RelayAdminController],
    providers: [{ provide: RelayAdminService, useValue: admin }],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(allow)
    .overrideGuard(AdminOnlyGuard)
    .useValue(allow)
    .compile();
  const app: INestApplication = moduleRef.createNestApplication();
  await app.init();
  return { app, admin };
}

describe('RelayAdminController routes', () => {
  it('GET /admin/relay-devices/:id returns the single device', async () => {
    const { app, admin } = await boot();
    const res = await request(app.getHttpServer())
      .get(`/admin/relay-devices/${ID}`)
      .expect(200);
    expect(res.body).toEqual({ id: ID });
    expect(admin.getDevice).toHaveBeenCalledWith(ID);
    await app.close();
  });

  it('GET /admin/relay-devices/hubs is still the hubs list, not an id', async () => {
    const { app, admin } = await boot();
    await request(app.getHttpServer())
      .get('/admin/relay-devices/hubs')
      .expect(200);
    expect(admin.listHubs).toHaveBeenCalled();
    expect(admin.getDevice).not.toHaveBeenCalled();
    await app.close();
  });
});
