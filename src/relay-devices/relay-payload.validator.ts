import {
  RELAY_ALLOWED_APS_KEYS,
  RELAY_ALLOWED_ROOT_KEYS,
  RELAY_MAX_KEY_FINGERPRINT_LENGTH,
  RELAY_MAX_ALERT_BODY_LENGTH,
  RELAY_MAX_ALERT_TITLE_LENGTH,
  RELAY_MAX_PAYLOAD_BYTES,
  RELAY_PUSH_TYPES,
} from './relay-devices.constants';
import { validateLiveActivityPayload } from './relay-live-activity.validator';

const INTERRUPTION_LEVELS = ['passive', 'active', 'time-sensitive'];
const MAX_THREAD_ID_LENGTH = 128;
const MAX_BADGE = 99999;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateAlert(alert: unknown, errors: string[]): void {
  if (!isPlainObject(alert)) {
    errors.push(
      'aps.alert must be an object with a title and an optional body',
    );
    return;
  }
  for (const key of Object.keys(alert)) {
    if (key !== 'title' && key !== 'body') {
      errors.push(
        `aps.alert.${key} is not allowed (neutral title and optional body only)`,
      );
    }
  }
  const title = alert.title;
  if (
    typeof title !== 'string' ||
    title.length === 0 ||
    title.length > RELAY_MAX_ALERT_TITLE_LENGTH
  ) {
    errors.push(
      `aps.alert.title must be a string of 1-${RELAY_MAX_ALERT_TITLE_LENGTH} chars`,
    );
  }
  if ('body' in alert) {
    const body = alert.body;
    if (
      typeof body !== 'string' ||
      body.length === 0 ||
      body.length > RELAY_MAX_ALERT_BODY_LENGTH
    ) {
      errors.push(
        `aps.alert.body must be a string of 1-${RELAY_MAX_ALERT_BODY_LENGTH} chars`,
      );
    }
  }
}

function validateAps(aps: unknown, errors: string[]): void {
  if (!isPlainObject(aps)) {
    errors.push('aps must be an object');
    return;
  }
  const allowed: readonly string[] = RELAY_ALLOWED_APS_KEYS;
  for (const key of Object.keys(aps)) {
    if (!allowed.includes(key)) {
      errors.push(`aps.${key} is not allowed`);
    }
  }
  if (aps['mutable-content'] !== 1) {
    errors.push('aps.mutable-content must be 1');
  }
  if ('alert' in aps) {
    validateAlert(aps.alert, errors);
  }
  if ('sound' in aps && typeof aps.sound !== 'string') {
    errors.push('aps.sound must be a string');
  }
  if (
    'thread-id' in aps &&
    (typeof aps['thread-id'] !== 'string' ||
      aps['thread-id'].length > MAX_THREAD_ID_LENGTH)
  ) {
    errors.push('aps.thread-id must be a short string');
  }
  if (
    'interruption-level' in aps &&
    !INTERRUPTION_LEVELS.includes(aps['interruption-level'] as string)
  ) {
    errors.push('aps.interruption-level is not allowed');
  }
  if (
    'badge' in aps &&
    !(
      Number.isInteger(aps.badge) &&
      (aps.badge as number) >= 0 &&
      (aps.badge as number) <= MAX_BADGE
    )
  ) {
    errors.push('aps.badge must be a small non-negative integer');
  }
}

/**
 * A WidgetKit reload carries nothing but `{ aps: { 'content-changed': true } }`:
 * no envelope, no alert, no other key.
 */
function validateWidgetsPayload(payload: unknown): string[] {
  if (!isPlainObject(payload)) {
    return ['payload must be an object'];
  }
  const errors: string[] = [];
  for (const key of Object.keys(payload)) {
    if (key !== 'aps') {
      errors.push(
        `${key} is not allowed at the payload root of a widgets push`,
      );
    }
  }
  const aps = payload.aps;
  if (!isPlainObject(aps)) {
    errors.push('aps must be an object');
    return errors;
  }
  for (const key of Object.keys(aps)) {
    if (key !== 'content-changed') {
      errors.push(`aps.${key} is not allowed on a widgets push`);
    }
  }
  if (aps['content-changed'] !== true) {
    errors.push('aps.content-changed must be true');
  }
  return errors;
}

/**
 * Shape check of a relayed payload: an opaque envelope (`e`) with a neutral
 * alert, so a leaked credential cannot be used to send readable spam.
 * Returns the list of problems; empty means accepted.
 */
export function validateRelayPayload(
  payload: unknown,
  pushType?: unknown,
): string[] {
  const errors: string[] = [];
  const types: readonly unknown[] = RELAY_PUSH_TYPES;
  if (pushType !== undefined && !types.includes(pushType)) {
    return [`pushType must be one of ${RELAY_PUSH_TYPES.join(', ')}`];
  }
  if (pushType === 'widgets') {
    return validateWidgetsPayload(payload);
  }
  if (pushType === 'liveactivity') {
    return validateLiveActivityPayload(payload, validateAlert);
  }
  const voip = pushType === 'voip' || pushType === 'pushtotalk';
  if (!isPlainObject(payload)) {
    return ['payload must be an object'];
  }
  if (
    Buffer.byteLength(JSON.stringify(payload), 'utf8') > RELAY_MAX_PAYLOAD_BYTES
  ) {
    errors.push(`payload exceeds ${RELAY_MAX_PAYLOAD_BYTES} bytes`);
  }
  const allowedRoot: readonly string[] = RELAY_ALLOWED_ROOT_KEYS;
  for (const key of Object.keys(payload)) {
    if (!allowedRoot.includes(key)) {
      errors.push(`${key} is not allowed at the payload root`);
    }
  }
  if (typeof payload.e !== 'string' || payload.e.length === 0) {
    errors.push('e must be a non-empty string');
  }
  if (voip) {
    // A call push carries no `aps`; the call id and the sealing-key
    // fingerprint are needed to open the envelope.
    if ('aps' in payload) {
      errors.push('aps is not allowed on a voip push');
    }
    for (const key of ['n', 'f'] as const) {
      if (typeof payload[key] !== 'string' || payload[key].length === 0) {
        errors.push(`${key} is required on a voip push`);
      }
    }
  }
  for (const key of ['a', 'n'] as const) {
    if (key in payload && typeof payload[key] !== 'string') {
      errors.push(`${key} must be a string`);
    }
  }
  if (
    'f' in payload &&
    (typeof payload.f !== 'string' ||
      payload.f.length === 0 ||
      payload.f.length > RELAY_MAX_KEY_FINGERPRINT_LENGTH)
  ) {
    errors.push(
      `f must be a string of 1-${RELAY_MAX_KEY_FINGERPRINT_LENGTH} chars`,
    );
  }
  if (!voip) {
    validateAps(payload.aps, errors);
  }
  return errors;
}
