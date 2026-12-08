import { createHash, randomBytes } from 'crypto';
import {
  RELAY_CREDENTIAL_DISPLAY_LENGTH,
  RELAY_CREDENTIAL_PREFIX,
} from './relay-devices.constants';

export interface GeneratedRelayCredential {
  /** Shown to the caller exactly once. */
  credential: string;
  /** SHA-256 hex; the only form stored. */
  hash: string;
  /** Short clear prefix for the admin view and events. */
  prefix: string;
}

export function hashRelayCredential(credential: string): string {
  return createHash('sha256').update(credential, 'utf8').digest('hex');
}

export function relayCredentialPrefix(credential: string): string {
  return credential.slice(0, RELAY_CREDENTIAL_DISPLAY_LENGTH);
}

export function generateRelayCredential(): GeneratedRelayCredential {
  const credential = `${RELAY_CREDENTIAL_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {
    credential,
    hash: hashRelayCredential(credential),
    prefix: relayCredentialPrefix(credential),
  };
}

export function isRelayCredentialShape(value: string): boolean {
  return (
    value.startsWith(RELAY_CREDENTIAL_PREFIX) &&
    value.length > RELAY_CREDENTIAL_PREFIX.length + 16 &&
    value.length < 128
  );
}

/** Extracts `rdc_…` from an `Authorization: Bearer` header, or null. */
export function extractRelayBearer(header: unknown): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match || !isRelayCredentialShape(match[1])) {
    return null;
  }
  return match[1];
}
