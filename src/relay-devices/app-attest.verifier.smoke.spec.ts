import { spawnSync } from 'child_process';
import { join } from 'path';

/**
 * Loads the REAL node-app-attest through NodeAppAttestVerifier (jest cannot
 * require ESM, so this runs in a child Node with ts-node) and checks that a
 * garbage attestation is refused. Skipped when the Node in use cannot
 * require(esm) (< 22.12): that is the same condition that breaks production.
 */
const [major, minor] = process.versions.node.split('.').map(Number);
const canRequireEsm = major > 22 || (major === 22 && minor >= 12);
const maybe = canRequireEsm ? it : it.skip;

describe('NodeAppAttestVerifier with the real library', () => {
  if (!canRequireEsm) {
    process.stderr.write(
      `skipped: Node ${process.versions.node} cannot require(esm) (needs >= 22.12)\n`,
    );
  }

  maybe('loads and refuses a garbage attestation', () => {
    const script = `
      const { NodeAppAttestVerifier } = require(${JSON.stringify(join(__dirname, 'app-attest.verifier.ts'))});
      new NodeAppAttestVerifier().verifyAttestation({
        attestation: Buffer.from('00', 'hex'), challenge: 'c', keyId: 'k',
        bundleIdentifier: 'a.b.c', teamIdentifier: 'TEAM123456',
      }).then(() => { console.log('ACCEPTED'); }, (e) => { console.log('REFUSED:' + e.message); });
    `;
    const res = spawnSync(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', '-e', script],
      { encoding: 'utf8', cwd: join(__dirname, '..', '..') },
    );
    expect(res.stdout).toContain('REFUSED:invalid attestation');
    expect(res.stdout).not.toContain('ACCEPTED');
  });
});
