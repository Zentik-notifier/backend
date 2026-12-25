import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { hashRelayCredential } from './relay-credential.util';
import { RelayPushDto } from './dto/relay-devices.dto';
import { RelayPushService, scopedCollapseId } from './relay-push.service';
import { validateRelayPayload } from './relay-payload.validator';
import { FakeRepo, makeActivities, makeDevice } from './relay-test-utils';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type {
  ExternalApnsPrebuiltVariantDto,
  ExternalNotifyRequestIosDto,
} from '../notifications/dto/external-notify.dto';
import { IOSPushService, SendResult } from '../notifications/ios-push.service';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import { RelayDevicesService } from './relay-devices.service';
import { RelayLimitsService } from './relay-limits.service';
import { RelayLiveActivitiesService } from './relay-live-activities.service';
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
  const sendPrebuilt = jest.fn(
    async (_request: ExternalNotifyRequestIosDto): Promise<SendResult> => ({
      success: true,
    }),
  );
  const module = await Test.createTestingModule({
    providers: [
      RelayPushService,
      { provide: getRepositoryToken(RelayDevice), useValue: devices },
      {
        provide: getRepositoryToken(RelayHub),
        useValue: new FakeRepo<RelayHub>(['hubId']),
      },
      { provide: RelayDevicesService, useValue: { markGone: jest.fn() } },
      {
        provide: RelayLimitsService,
        useValue: { consume: jest.fn(async () => ({ allowed: true })) },
      },
      {
        provide: ServerSettingsService,
        useValue: { isAllowedPushAppId: jest.fn(async () => true) },
      },
      { provide: IOSPushService, useValue: { sendPrebuilt } },
      {
        provide: RelayLiveActivitiesService,
        useValue: makeActivities().activities,
      },
    ],
  }).compile();
  return { service: module.get(RelayPushService), sendPrebuilt };
}

/** The encrypted variant the relay handed to APNs for the one request it sent. */
function sentVariant(
  sendPrebuilt: jest.Mock<Promise<SendResult>, [ExternalNotifyRequestIosDto]>,
): ExternalApnsPrebuiltVariantDto | undefined {
  const payload = sendPrebuilt.mock.calls[0]?.[0].payload;
  return payload !== undefined && 'encrypted' in payload
    ? payload.encrypted
    : undefined;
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

      const { service, sendPrebuilt } = await build();
      await service.push(CREDENTIAL, body);
      const sent = sentVariant(sendPrebuilt);
      expect(sent?.expiry).toBe(c.relayBody.expiration);
      expect(sent?.collapseId).toBe(
        scopedCollapseId(
          makeDevice({ hubId: 'hub-0000001' }),
          c.relayBody.collapseId,
        ),
      );
      expect(sent?.payload).toEqual(c.relayBody.payload);
    },
  );

  it('an old hub that sends neither field gets today behaviour', async () => {
    const { service, sendPrebuilt } = await build();
    await service.push(CREDENTIAL, {
      payload: vector.cases[0].relayBody.payload,
    });
    const sent = sentVariant(sendPrebuilt);
    expect(sent?.expiry).toBeUndefined();
    expect(sent?.collapseId).toBeUndefined();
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
