import { createHash } from 'crypto';

/**
 * Canonical strings the phone hashes into App Attest `clientDataHash`. The
 * server rebuilds them from the request, so a signature binds the exact
 * request fields, the route and the single-use challenge.
 */
export function canonicalRegistration(fields: {
  challenge: string;
  appId: string;
  hubId: string | null;
  apnsToken: string;
}): string {
  return [
    'v1',
    'register',
    fields.challenge,
    fields.appId,
    fields.hubId ?? '',
    fields.apnsToken,
  ].join('|');
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function canonicalAssertion(fields: {
  method: string;
  path: string;
  challenge: string;
  body: Buffer | undefined;
}): string {
  return [
    'v1',
    'assert',
    fields.method.toUpperCase(),
    fields.path,
    fields.challenge,
    sha256Hex(fields.body ?? Buffer.alloc(0)),
  ].join('|');
}
