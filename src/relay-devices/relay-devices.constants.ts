/** Credential prefix: every send credential looks like `rdc_<base64url>`. */
export const RELAY_CREDENTIAL_PREFIX = 'rdc_';
/** Characters of the credential kept in clear for the admin view and events. */
export const RELAY_CREDENTIAL_DISPLAY_LENGTH = 10;

export const RELAY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const RELAY_CHALLENGE_BYTES = 32;

/** Only the production APNs/App Attest environment is accepted (no dev exemption). */
export const RELAY_ENVIRONMENT = 'production';
export const RELAY_PLATFORM_IOS = 'ios';

export const RELAY_MAX_PAYLOAD_BYTES = 4096;

/** `alert` is the default (neutral alert + `aps`); `voip` is a PushKit call push. */
export const RELAY_PUSH_TYPES = [
  'alert',
  'voip',
  'pushtotalk',
  'widgets',
  'liveactivity',
] as const;
export type RelayPushType = (typeof RELAY_PUSH_TYPES)[number];
/** PushKit topic suffix: the VoIP topic is `<bundle id>.voip`. */
export const RELAY_VOIP_TOPIC_SUFFIX = '.voip';
/** Push-to-talk topic: the PTChannel wake topic is `<bundle id>.voip-ptt`. */
export const RELAY_PTT_TOPIC_SUFFIX = '.voip-ptt';
/**
 * The independent Watch app's bundle id is the phone's plus this suffix; its
 * PushKit topic is `<watch bundle id>.voip`.
 */
/** WidgetKit reload topic: `<bundle id>.push-type.widgets`. */
export const RELAY_WIDGETS_TOPIC_SUFFIX = '.push-type.widgets';
/**
 * The widget reload bucket (planning#1443): a burst of 10, one token back every 5 minutes, per
 * device. Each reload makes the phone re-read every widget, and iOS budgets them anyway.
 */
export const RELAY_WIDGET_BURST = 10;
export const RELAY_WIDGET_REFILL_MS = 5 * 60 * 1000;
/** ActivityKit topic: `<bundle id>.push-type.liveactivity`. */
export const RELAY_LIVE_ACTIVITY_TOPIC_SUFFIX = '.push-type.liveactivity';
/**
 * The Live Activity bucket (planning#1596): a burst of 20, one token back every 2 minutes, per
 * device. A wash is 5-8 pushes and three runs may overlap; only a start also counts as an alert.
 */
export const RELAY_LIVE_ACTIVITY_BURST = 20;
export const RELAY_LIVE_ACTIVITY_REFILL_MS = 2 * 60 * 1000;
/** The system keeps an activity 8 hours active and 4 more on the Lock Screen. */
export const RELAY_LIVE_ACTIVITY_TTL_MS = 12 * 60 * 60 * 1000;
/**
 * Seconds to wait before asking again for a pending activity: as long as it has been pending already,
 * within these bounds. A phone answers in seconds or, when the app may not run, not at all.
 */
export const RELAY_LIVE_ACTIVITY_PENDING_RETRY_S = {
  min: 5,
  max: 300,
} as const;
/** Activities remembered per device; the oldest makes room. */
export const RELAY_LIVE_ACTIVITY_MAX_PER_DEVICE = 8;
/** `liveActivityIdOf`: a SHA-256 in base64url. */
export const RELAY_LIVE_ACTIVITY_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const RELAY_LIVE_ACTIVITY_EVENTS = ['start', 'update', 'end'] as const;
export const RELAY_LIVE_ACTIVITY_PRIORITIES = [5, 10] as const;
export const RELAY_WATCH_APP_SUFFIX = '.watchkitapp';
/**
 * Which token a `voip` push goes to when the sender names one. Absent means
 * the phone's own PushKit token. (`pushtotalk` has its own push type.)
 */
export const RELAY_VOIP_TOKEN_KINDS = ['watch-voip'] as const;
export type RelayVoipTokenKind = (typeof RELAY_VOIP_TOKEN_KINDS)[number];
export const RELAY_MAX_ALERT_TITLE_LENGTH = 64;
/** The optional alert body is a neutral line ("open the app to see it"), never content. */
export const RELAY_MAX_ALERT_BODY_LENGTH = 120;
/**
 * Root keys of a relayed payload. `f` is the fingerprint of the key that sealed
 * `e`, so a phone paired with several hubs knows which key opens it.
 */
export const RELAY_ALLOWED_ROOT_KEYS = ['aps', 'e', 'a', 'n', 'f'] as const;
export const RELAY_MAX_KEY_FINGERPRINT_LENGTH = 128;
export const RELAY_ALLOWED_APS_KEYS = [
  'alert',
  'sound',
  'thread-id',
  'interruption-level',
  'badge',
  'mutable-content',
] as const;

/** Per-IP throttles (requests per window) on the anonymous entry points. */
export const RELAY_CHALLENGE_THROTTLE = { limit: 60, ttl: 60_000 };
export const RELAY_REGISTER_THROTTLE = { limit: 10, ttl: 60_000 };

export const RELAY_BURST_WINDOW_MS = 60_000;
export const RELAY_HUB_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export type RelayDeviceStatus = 'active' | 'revoked' | 'gone';

/** Who ended a relay device; goes on the event and in `revokedReason`. */
export type RelayRevokeSource =
  | 'hub'
  | 'app'
  | 'admin'
  | 'admin-hub-block'
  | 'apns-gone';

export const RELAY_TOKEN_KINDS = ['apns', 'fcm'] as const;
export type RelayTokenKind = (typeof RELAY_TOKEN_KINDS)[number];

/** Longest client app version string stored. */
export const RELAY_APP_VERSION_MAX = 60;

/**
 * How long a revoked device stays in the table before the cleanup deletes it.
 * Counted from `revokedAt`; a row that is active, gone or has no date is never deleted.
 */
export const RELAY_REVOKED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** One cleanup run deletes at most batch size x batches rows; the rest waits for the next run. */
export const RELAY_PURGE_BATCH_SIZE = 500;
export const RELAY_PURGE_MAX_BATCHES = 20;
