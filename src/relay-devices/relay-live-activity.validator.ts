import {
  RELAY_LIVE_ACTIVITY_EVENTS,
  RELAY_MAX_KEY_FINGERPRINT_LENGTH,
  RELAY_MAX_PAYLOAD_BYTES,
} from './relay-devices.constants';

export type RelayLiveActivityEvent =
  (typeof RELAY_LIVE_ACTIVITY_EVENTS)[number];

/** Keys every event may carry, and those only one event may. */
const COMMON_KEYS = [
  'timestamp',
  'event',
  'content-state',
  'stale-date',
  'relevance-score',
];
const EVENT_KEYS: Record<RelayLiveActivityEvent, readonly string[]> = {
  start: [
    ...COMMON_KEYS,
    'alert',
    'attributes-type',
    'attributes',
    'input-push-token',
  ],
  update: COMMON_KEYS,
  end: [...COMMON_KEYS, 'dismissal-date'],
};
/** The Swift type name of the attributes: an identifier, nothing to read. */
const ATTRIBUTES_TYPE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MAX_VERSION = 1000;
const SEALED = /^[A-Za-z0-9+/_-]+={0,2}$/;
const MAX_RELEVANCE = 1000;

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEpochSeconds(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function isEvent(value: unknown): value is RelayLiveActivityEvent {
  return RELAY_LIVE_ACTIVITY_EVENTS.some((event) => event === value);
}

/** The event and sealed attributes of a payload `validateLiveActivityPayload` accepted. */
export function readLiveActivityPayload(payload: PlainObject): {
  event: RelayLiveActivityEvent;
  sealedAttributes: string | null;
} | null {
  const aps = payload.aps;
  if (!isPlainObject(aps) || !isEvent(aps.event)) return null;
  const attributes = aps.attributes;
  const sealed = isPlainObject(attributes) ? attributes.e : null;
  return {
    event: aps.event,
    sealedAttributes: typeof sealed === 'string' ? sealed : null,
  };
}

/** Exactly `{v, f, e}`: a layout version, the sealing key's fingerprint, a sealed text. */
function validateSealed(name: string, value: unknown, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`aps.${name} must be an object`);
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'v' && key !== 'f' && key !== 'e') {
      errors.push(`aps.${name}.${key} is not allowed`);
    }
  }
  const { v, f, e } = value;
  if (!Number.isInteger(v) || Number(v) < 1 || Number(v) > MAX_VERSION) {
    errors.push(`aps.${name}.v must be a small positive integer`);
  }
  if (
    typeof f !== 'string' ||
    f.length === 0 ||
    f.length > RELAY_MAX_KEY_FINGERPRINT_LENGTH
  ) {
    errors.push(
      `aps.${name}.f must be a string of 1-${RELAY_MAX_KEY_FINGERPRINT_LENGTH} chars`,
    );
  }
  if (typeof e !== 'string' || !SEALED.test(e)) {
    errors.push(`aps.${name}.e must be a base64 string`);
  }
}

/**
 * An ActivityKit payload (planning#1596): nothing at the root but `aps`, and in it only the system's
 * own fields and sealed `{v, f, e}` content. The start is the one event that names a type and asks for
 * an update token. It is also the only one with an alert, neutral and without a sound: Apple refuses a
 * start without it, and an alert on an update would be readable text outside the caps of the alerts.
 */
export function validateLiveActivityPayload(
  payload: unknown,
  validateAlert: (alert: unknown, errors: string[]) => void,
): string[] {
  if (!isPlainObject(payload)) return ['payload must be an object'];
  const errors: string[] = [];
  if (
    Buffer.byteLength(JSON.stringify(payload), 'utf8') > RELAY_MAX_PAYLOAD_BYTES
  ) {
    errors.push(`payload exceeds ${RELAY_MAX_PAYLOAD_BYTES} bytes`);
  }
  for (const key of Object.keys(payload)) {
    if (key !== 'aps') {
      errors.push(
        `${key} is not allowed at the payload root of a liveactivity push`,
      );
    }
  }
  const aps = payload.aps;
  if (!isPlainObject(aps)) {
    errors.push('aps must be an object');
    return errors;
  }
  const event = aps.event;
  if (!isEvent(event)) {
    errors.push(
      `aps.event must be one of ${RELAY_LIVE_ACTIVITY_EVENTS.join(', ')}`,
    );
    return errors;
  }
  for (const key of Object.keys(aps)) {
    if (!EVENT_KEYS[event].includes(key)) {
      errors.push(`aps.${key} is not allowed on a liveactivity ${event}`);
    }
  }
  if (!isEpochSeconds(aps.timestamp)) {
    errors.push('aps.timestamp must be epoch seconds');
  }
  for (const key of ['stale-date', 'dismissal-date']) {
    if (key in aps && !isEpochSeconds(aps[key])) {
      errors.push(`aps.${key} must be epoch seconds`);
    }
  }
  const relevance = aps['relevance-score'];
  if (
    'relevance-score' in aps &&
    !(
      typeof relevance === 'number' &&
      relevance >= 0 &&
      relevance <= MAX_RELEVANCE
    )
  ) {
    errors.push(
      `aps.relevance-score must be a number from 0 to ${MAX_RELEVANCE}`,
    );
  }
  validateSealed('content-state', aps['content-state'], errors);
  if (event === 'start') {
    validateAlert(aps.alert, errors);
    const type = aps['attributes-type'];
    if (typeof type !== 'string' || !ATTRIBUTES_TYPE.test(type)) {
      errors.push('aps.attributes-type must be a type name');
    }
    validateSealed('attributes', aps.attributes, errors);
    if (aps['input-push-token'] !== 1) {
      errors.push('aps.input-push-token must be 1');
    }
  }
  return errors;
}
