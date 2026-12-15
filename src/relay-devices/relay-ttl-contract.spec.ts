import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { hashRelayCredential } from './relay-credential.util';
import { RelayPushDto } from './dto/relay-devices.dto';
import { RelayPushService } from './relay-push.service';
import { validateRelayPayload } from './relay-payload.validator';
import { FakeRepo, makeDevice } from './relay-test-utils';
import { RelayDevice } from './relay-device.entity';
import { RelayHub } from './relay-hub.entity';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Contract with the hub (planning#1242 R0). `relay-ttl-vector.json` is byte-identical to the hub's
 * `addon-provider-personal-devices/src/__tests__/fixtures/relay-ttl-vector.json`; the hub's spec
 * proves it BUILDS these bodies, this one proves the relay ACCEPTS them and turns them into
 * `apns-expiration` and `apns-collapse-id`.
 */
const vector: {
  cases: Array<{
    name: string;
    relayBody: {
      payload: Record<string, unknown>;
      priority: number;
      expiration: number;
      collapseId?: string;
    };
  }>;
} = JSON.parse(readFileSync(join(__dirname, 'relay-ttl-vector.json'), 'utf8'));
const CREDENTIAL = 'rdc_' + 'k'.repeat(43);

async function build() {
  const devices = new FakeRepo<RelayDevice>();
  await devices.save(
    makeDevice({ credentialHash: hashRelayCredential(CREDENTIAL) }),
  );
  const ios = { sendPrebuilt: jest.fn(async () => ({ success: true })) };
  const service = new RelayPushService(
    devices as any,
    new FakeRepo<RelayHub>(['hubId']) as any,
    { markGone: jest.fn() } as any,
    { consume: jest.fn(async () => ({ allowed: true })) } as any,
    { isAllowedPushAppId: jest.fn(async () => true) } as any,
    ios as any,
  );
  return { service, ios };
}

describe('hub to relay TTL contract', () => {
  it.each(vector.cases)(
    'accepts the hub body and sends it with the TTL: $name',
    async (c) => {
      const body = plainToInstance(RelayPushDto, c.relayBody);
      expect(
        await validate(body, { whitelist: true, forbidNonWhitelisted: true }),
      ).toHaveLength(0);
      expect(validateRelayPayload(body.payload, body.pushType)).toEqual([]);

      const { service, ios } = await build();
      await service.push(CREDENTIAL, body);
      const sent = (ios.sendPrebuilt.mock.calls as any)[0][0].payload.encrypted;
      expect(sent.expiry).toBe(c.relayBody.expiration);
      expect(sent.collapseId).toBe(c.relayBody.collapseId);
      expect(sent.payload).toEqual(c.relayBody.payload);
    },
  );

  it('an old hub that sends neither field gets today behaviour', async () => {
    const { service, ios } = await build();
    await service.push(CREDENTIAL, {
      payload: vector.cases[0].relayBody.payload,
    });
    const sent = (ios.sendPrebuilt.mock.calls as any)[0][0].payload.encrypted;
    expect(sent.expiry).toBeUndefined();
    expect(sent.collapseId).toBeUndefined();
  });

  it('refuses a collapseId over 64 bytes or with non-ASCII', async () => {
    for (const collapseId of ['x'.repeat(65), 'è:1', '']) {
      const dto = plainToInstance(RelayPushDto, {
        payload: {},
        collapseId,
      });
      expect((await validate(dto)).length).toBeGreaterThan(0);
    }
  });
});
