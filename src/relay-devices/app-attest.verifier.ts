import { Injectable, Logger } from '@nestjs/common';

export const APP_ATTEST_VERIFIER = Symbol('APP_ATTEST_VERIFIER');

export interface VerifiedAttestation {
  /** SPKI PEM of the attested key. */
  publicKey: string;
  receipt: Buffer;
  environment: 'production' | 'development';
}

export interface VerifyAttestationInput {
  attestation: Buffer;
  /** The canonical string the client hashed into the attestation. */
  challenge: string;
  keyId: string;
  bundleIdentifier: string;
  teamIdentifier: string;
}

export interface VerifyAssertionInput {
  assertion: Buffer;
  /** The canonical string the client hashed into the assertion. */
  payload: string;
  publicKey: string;
  bundleIdentifier: string;
  teamIdentifier: string;
  signCount: number;
}

/**
 * Thin port over the App Attest library so the rest of the module (and its
 * specs) never touches CBOR/X.509. Both methods throw on any invalid input.
 */
export interface AppAttestVerifier {
  verifyAttestation(
    input: VerifyAttestationInput,
  ): Promise<VerifiedAttestation>;
  verifyAssertion(input: VerifyAssertionInput): Promise<{ signCount: number }>;
}

/** The attestation library could not be loaded: a server fault, never the client's. */
export class AppAttestUnavailableError extends Error {}

type NodeAppAttest = typeof import('node-app-attest');

@Injectable()
export class NodeAppAttestVerifier implements AppAttestVerifier {
  private readonly logger = new Logger(NodeAppAttestVerifier.name);
  private lib: Promise<NodeAppAttest> | null = null;

  /**
   * The library is ESM-only and loads on first use (require(esm), needs Node
   * >= 22.12). A load failure is logged as an error naming the cause and
   * surfaces as AppAttestUnavailableError (503), not as a client 401.
   */
  private async load(): Promise<NodeAppAttest> {
    try {
      this.lib ??= import('node-app-attest');
      return await this.lib;
    } catch (error) {
      this.lib = null;
      const cause = (error as Error).message;
      this.logger.error(
        `App Attest library failed to load on Node ${process.versions.node} ` +
          `(needs Node >= 22.12 for require(esm)): ${cause}`,
      );
      throw new AppAttestUnavailableError(
        `node-app-attest not loadable: ${cause}`,
      );
    }
  }

  async verifyAttestation(
    input: VerifyAttestationInput,
  ): Promise<VerifiedAttestation> {
    const { verifyAttestation } = await this.load();
    const result = verifyAttestation({
      attestation: input.attestation,
      challenge: input.challenge,
      keyId: input.keyId,
      bundleIdentifier: input.bundleIdentifier,
      teamIdentifier: input.teamIdentifier,
      // TestFlight/production only: a development attestation is refused.
      allowDevelopmentEnvironment: false,
    });
    return {
      publicKey: result.publicKey,
      receipt: result.receipt,
      environment:
        result.environment === 'production' ? 'production' : 'development',
    };
  }

  async verifyAssertion(
    input: VerifyAssertionInput,
  ): Promise<{ signCount: number }> {
    const { verifyAssertion } = await this.load();
    return verifyAssertion({
      assertion: input.assertion,
      payload: input.payload,
      publicKey: input.publicKey,
      bundleIdentifier: input.bundleIdentifier,
      teamIdentifier: input.teamIdentifier,
      signCount: input.signCount,
    });
  }
}
