import {
  constants,
  createDecipheriv,
  createECDH,
  privateDecrypt,
  randomBytes,
} from 'crypto';
import * as webpush from 'web-push';
import { LocaleService } from '../common/services/locale.service';
import { generateRSAKeyPair } from '../common/utils/cryptoUtils';
import { Notification } from '../entities/notification.entity';
import { UserDevice } from '../entities/user-device.entity';
import { NtfyService } from '../external-notify-system/providers/ntfy/ntfy.service';
import { ServerSettingsService } from '../server-manager/server-settings.service';
import { DevicePlatform } from '../users/dto';
import {
  ExternalNotifyRequestIosDto,
  IosDeliveryStrategy,
} from './dto/external-notify.dto';
import { FirebasePushService } from './firebase-push.service';
import { IOSPushService } from './ios-push.service';
import { AutoActionSettings } from './notification-actions.util';
import { PushNotificationOrchestratorService } from './push-orchestrator.service';
import { WebPushService } from './web-push.service';

/** What APNs, FCM, the web push services and ntfy accept, in bytes. */
const LIMIT = 4096;

const BODIES: [string, string][] = [
  ['Latin', 'Lorem ipsum '.repeat(334).slice(0, 4000)],
  ['three-byte', '日本語の本文'.repeat(667).slice(0, 4000)],
  ['emoji', '👨‍👩‍👧‍👦'.repeat(363)],
  ['JSON-escaped', '"\n\\\t'.repeat(1000)],
];

const SETTINGS: AutoActionSettings = {
  autoAddDeleteAction: true,
  autoAddMarkAsReadAction: true,
  autoAddOpenNotificationAction: true,
  defaultSnoozes: [15, 30, 60],
  defaultPostpones: [60],
};

const bytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), 'utf8');

const notificationOf = (body: string, extra: object = {}) =>
  ({
    id: '00000000-0000-4000-8000-000000000001',
    message: {
      id: '00000000-0000-4000-8000-000000000002',
      bucketId: '00000000-0000-4000-8000-000000000003',
      title: 'A title',
      subtitle: 'A subtitle',
      body,
      deliveryType: 'NORMAL',
      actions: [],
      attachments: [
        { mediaType: 'IMAGE', url: 'https://example.com/image.jpg' },
      ],
      bucket: { name: 'Bucket', iconUrl: 'https://example.com/icon.png' },
      ...extra,
    },
  }) as unknown as Notification;

/** Actions so big that no body fits beside them. */
const bigActions = {
  actions: Array.from({ length: 10 }, (_, i) => ({
    type: 'NAVIGATE',
    value: `https://example.com/${'x'.repeat(400)}/${i}`,
    title: `Action ${i}`,
  })),
};

/** Whole characters from the start of `full`, then an ellipsis. */
const expectCut = (cut: string, full: string) => {
  expect(cut.endsWith('…')).toBe(true);
  const head = cut.slice(0, -1);
  expect(head.length).toBeGreaterThanOrEqual(200);
  expect(full.startsWith(head)).toBe(true);
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const boundaries = Array.from(segmenter.segment(full), (s) => s.index);
  expect(boundaries).toContain(head.length);
};

const decryptEnvelope = (blob: string, privateKey: string) => {
  const envelope = JSON.parse(
    Buffer.from(blob, 'base64').toString('utf8'),
  ) as Record<'k' | 'i' | 'p' | 't', string>;
  const part = (name: 'k' | 'i' | 'p' | 't') =>
    Buffer.from(envelope[name], 'base64');
  const key = privateDecrypt(
    {
      key: JSON.parse(privateKey) as string,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    part('k'),
  );
  const decipher = createDecipheriv('aes-256-gcm', key, part('i'));
  decipher.setAuthTag(part('t'));
  return JSON.parse(
    Buffer.concat([decipher.update(part('p')), decipher.final()]).toString(
      'utf8',
    ),
  ) as { bdy: string; tit: string };
};

describe('push of a 4000-character body', () => {
  const locale = {
    getTranslatedText: (_locale: string, key: string) => key,
  } as unknown as LocaleService;
  const serverSettings = {
    getEffectiveApnBundleId: () => Promise.resolve('com.test.app'),
    getSettingByType: () => Promise.resolve(null),
  } as unknown as ServerSettingsService;

  let ios: IOSPushService;
  let firebase: FirebasePushService;
  let web: WebPushService;
  let device: UserDevice;
  let privateKey: string;
  let apnsPayloads: any[];

  beforeAll(async () => {
    const keys = await generateRSAKeyPair();
    privateKey = keys.privateKey;
    device = {
      id: 'device-1',
      userId: 'user-1',
      platform: DevicePlatform.IOS,
      deviceToken: 'token-1',
      publicKey: keys.publicKey,
    } as UserDevice;
  });

  beforeEach(() => {
    apnsPayloads = [];
    ios = new IOSPushService(locale, serverSettings);
    // Refuses by size, as APNs does.
    const provider = {
      send: (notification: { rawPayload: any }, token: string) => {
        apnsPayloads.push(notification.rawPayload);
        return Promise.resolve(
          bytes(notification.rawPayload) <= LIMIT
            ? { sent: [{ device: token }], failed: [] }
            : {
                sent: [],
                failed: [
                  {
                    device: token,
                    status: 413,
                    response: { reason: 'PayloadTooLarge' },
                  },
                ],
              },
        );
      },
    };
    Object.assign(ios, { provider, initialized: true });
    firebase = new FirebasePushService(ios, locale, serverSettings);
    web = new WebPushService(locale, serverSettings);
  });

  describe.each(BODIES)('%s', (_name, body) => {
    it('iOS, encrypted: accepted at the first send, with a cut body in the envelope', async () => {
      const notification = notificationOf(body);
      const result = await ios.send(notification, [device], SETTINGS);

      expect(result.success).toBe(true);
      expect(apnsPayloads).toHaveLength(1);
      expect(apnsPayloads[0].aps.alert).toEqual({
        title: 'Encrypted Notification',
      });
      expect(apnsPayloads[0].bdy).toBeUndefined();
      const sensitive = decryptEnvelope(apnsPayloads[0].e, privateKey);
      expect(sensitive.tit).toBe('A title');
      expectCut(sensitive.bdy, body);
      expect(notification.message.body).toBe(body);
    });

    it('iOS, no device key: accepted at the first send, same cut body in the alert', async () => {
      const plain = { ...device, publicKey: null } as unknown as UserDevice;
      const result = await ios.send(notificationOf(body), [plain], SETTINGS);

      expect(result.success).toBe(true);
      expect(apnsPayloads).toHaveLength(1);
      expectCut(apnsPayloads[0].aps.alert.body, body);
      expect(apnsPayloads[0].bdy).toBe(apnsPayloads[0].aps.alert.body);
    });

    it('iOS, envelope too big for another reason: selfDownload is accepted, with a cut banner', async () => {
      const result = await ios.send(
        notificationOf(body, bigActions),
        [device],
        SETTINGS,
      );

      expect(result.success).toBe(true);
      expect(apnsPayloads).toHaveLength(2);
      expect(apnsPayloads[1].selfDownload).toBe(true);
      expectCut(apnsPayloads[1].aps.alert.body, body);
    });

    it('Android: the FCM message fits', async () => {
      const { message } = await firebase.buildFirebaseMessage(
        notificationOf(body),
        ['token-1'],
        SETTINGS,
      );
      const { tokens, ...sent } = message;
      expect(tokens).toEqual(['token-1']);
      expect(bytes(sent)).toBeLessThanOrEqual(LIMIT);
      expectCut((message.apns?.payload as any).bdy, body);
    });

    it('web: the encrypted request fits', async () => {
      const { payload } = await web.buildWebPayload(
        notificationOf(body),
        SETTINGS,
      );
      expectCut(payload.body, body);

      const ecdh = createECDH('prime256v1');
      const request = webpush.generateRequestDetails(
        {
          endpoint: 'https://push.example.com/1',
          keys: {
            p256dh: ecdh.generateKeys('base64url'),
            auth: randomBytes(16).toString('base64url'),
          },
        },
        JSON.stringify(payload),
      );
      expect(request.body.length).toBeLessThanOrEqual(LIMIT);
    });

    it('passthrough: every variant fits, and the relaying server sends the first one', async () => {
      const buildFor = (platform: DevicePlatform) =>
        (
          PushNotificationOrchestratorService.prototype as any
        ).buildExternalPayload.call(
          {
            usersService: {
              getMultipleUserSettings: () =>
                Promise.resolve(
                  new Map([['UnencryptOnBigPayload', { valueBool: true }]]),
                ),
            },
            buildAutoActionSettings: () => SETTINGS,
            iosPushService: ios,
            firebasePushService: firebase,
            webPushService: web,
          },
          notificationOf(body),
          { ...device, platform },
        );

      const request = await buildFor(DevicePlatform.IOS);
      const { encrypted, unencrypted, selfDownload } = request.payload;
      for (const variant of [encrypted, unencrypted, selfDownload]) {
        expect(bytes(variant.payload)).toBeLessThanOrEqual(LIMIT);
      }
      expectCut(selfDownload.payload.aps.alert.body, body);
      const sent = await ios.sendPrebuilt(
        request as ExternalNotifyRequestIosDto,
      );
      expect(sent.results?.map((r) => r.sentWith)).toEqual([
        IosDeliveryStrategy.ENCRYPTED,
      ]);
      expect(sent.success).toBe(true);

      const webRequest = await buildFor(DevicePlatform.WEB);
      expectCut(webRequest.payload.body, body);
    });

    it('ntfy: the published body fits', async () => {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id: 'x', time: 1 }),
      } as Response);
      await new NtfyService().publishMessage(
        notificationOf(body).message,
        'https://ntfy.example.com',
        'topic',
      );
      const sent = fetchMock.mock.calls[0][1]?.body as string;
      fetchMock.mockRestore();
      expect(Buffer.byteLength(sent, 'utf8')).toBeLessThanOrEqual(LIMIT);
      // 4000 Latin characters fit whole.
      if (Buffer.byteLength(body, 'utf8') <= LIMIT) {
        expect(sent).toBe(body);
      } else {
        expectCut(sent, body);
      }
    });
  });

  it('a short body is never cut to make room for big actions: the fallback carries it whole', async () => {
    await ios.send(notificationOf('Short body', bigActions), [device]);

    expect(decryptEnvelope(apnsPayloads[0].e, privateKey).bdy).toBe(
      'Short body',
    );
    expect(apnsPayloads[1].selfDownload).toBe(true);
    expect(apnsPayloads[1].aps.alert.body).toBe('Short body');
  });

  describe('when only a few words of the body would fit', () => {
    const body = 'word '.repeat(60).trim();
    const tagsOf = (size: number) => ({ tags: ['x'.repeat(size)] });

    it('iOS: the encrypted payload is not cut, the fallback carries the body whole', async () => {
      const extra = tagsOf(1300);
      const withoutBody = await ios.buildAPNsPayload(
        notificationOf('', extra),
        SETTINGS,
        device,
      );
      expect(withoutBody.payloadSizeBytes).toBeLessThan(LIMIT);

      await ios.send(notificationOf(body, extra), [device], SETTINGS);
      expect(apnsPayloads).toHaveLength(2);
      expect(decryptEnvelope(apnsPayloads[0].e, privateKey).bdy).toBe(body);
      expect(apnsPayloads[1].aps.alert.body).toBe(body);
    });

    it('Android: the body is cut all the same, there is no fallback', async () => {
      const { message } = await firebase.buildFirebaseMessage(
        notificationOf(body, tagsOf(2900)),
        [],
        SETTINGS,
      );
      const { bdy } = message.apns?.payload as any;
      expect(bytes({ apns: message.apns })).toBeLessThanOrEqual(LIMIT);
      expect(bdy).toMatch(/^word.*…$/);
      expect(bdy.length).toBeLessThan(200);
    });
  });

  it('a body that fits is sent whole on every platform', async () => {
    const body = '日'.repeat(100);
    const notification = notificationOf(body);
    await ios.send(notification, [device], SETTINGS);
    expect(decryptEnvelope(apnsPayloads[0].e, privateKey).bdy).toBe(body);
    const { message } = await firebase.buildFirebaseMessage(notification, []);
    expect((message.apns?.payload as any).bdy).toBe(body);
    const { payload } = await web.buildWebPayload(notification);
    expect(payload.body).toBe(body);
  });
});
