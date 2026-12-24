import type {
  PasskeyAssertion,
  PasskeyAttestation,
  PasskeyCreationOptions,
  PasskeyRequestOptions,
} from "../types/index.ts";
import { keyBytes } from "./notifications.ts";

// Passkeys in the browser (docs/specification.md 5.3): the only place that talks to `navigator.credentials`. The
// options come from the server and the answers go to it as JSON, with binary values in base64url.

// Why there is no passkey. `cancelled`: the person closed the browser's dialog, or it ran out, or no passkey was at
// hand; browsers do not tell these apart. `exists`: the device or security key has one for this account already.
export type PasskeyProblem = "cancelled" | "exists" | "failed";

export class PasskeyError extends Error {
  readonly problem: PasskeyProblem;

  constructor(problem: PasskeyProblem, cause?: unknown) {
    super(`No passkey: ${problem}`, { cause });
    this.name = "PasskeyError";
    this.problem = problem;
  }
}

export function passkeyProblem(error: unknown): PasskeyProblem | null {
  return error instanceof PasskeyError ? error.problem : null;
}

// A passkey belongs to a host name; under an IP address the server offers none (NewPasskeys in
// apps/server/internal/auth/passkeys.go).
export function mayHoldPasskeys(hostname: string): boolean {
  return !hostname.startsWith("[") && !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}

export function passkeysSupported(): boolean {
  return "PublicKeyCredential" in window && "credentials" in navigator && mayHoldPasskeys(window.location.hostname);
}

export function toBase64Url(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function bytesOf(value: string): Uint8Array<ArrayBuffer> {
  const bytes = keyBytes(value);
  if (bytes === null) {
    throw new PasskeyError("failed");
  }
  return bytes;
}

function descriptors(passkeys: PasskeyRequestOptions["allowCredentials"]): PublicKeyCredentialDescriptor[] {
  return passkeys.map(({ type, id, transports }) => ({
    type,
    id: bytesOf(id),
    // Browsers skip a transport they do not know.
    transports: transports as AuthenticatorTransport[],
  }));
}

export function creationOptions(options: PasskeyCreationOptions): PublicKeyCredentialCreationOptions {
  return {
    challenge: bytesOf(options.challenge),
    rp: options.rp,
    user: { ...options.user, id: bytesOf(options.user.id) },
    pubKeyCredParams: options.pubKeyCredParams,
    excludeCredentials: descriptors(options.excludeCredentials),
    authenticatorSelection: {
      residentKey: options.authenticatorSelection.residentKey as ResidentKeyRequirement,
      userVerification: options.authenticatorSelection.userVerification as UserVerificationRequirement,
    },
    attestation: options.attestation as AttestationConveyancePreference,
    timeout: options.timeout,
  };
}

export function requestOptions(options: PasskeyRequestOptions): PublicKeyCredentialRequestOptions {
  return {
    challenge: bytesOf(options.challenge),
    rpId: options.rpId,
    allowCredentials: descriptors(options.allowCredentials),
    userVerification: options.userVerification as UserVerificationRequirement,
    timeout: options.timeout,
  };
}

function problemOf(error: unknown): PasskeyError {
  if (error instanceof PasskeyError) {
    return error;
  }
  // A DOMException, by its name: some browsers hand over one from another realm.
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError") {
    return new PasskeyError("cancelled", error);
  }
  return new PasskeyError(name === "InvalidStateError" ? "exists" : "failed", error);
}

// Has the browser make a passkey. The browser asks the person, and `signal` closes its dialog.
export async function makePasskey(options: PasskeyCreationOptions, signal: AbortSignal): Promise<PasskeyAttestation> {
  try {
    const credential = (await navigator.credentials.create({
      publicKey: creationOptions(options),
      signal,
    })) as PublicKeyCredential | null;
    if (credential === null) {
      throw new PasskeyError("failed");
    }
    const response = credential.response as AuthenticatorAttestationResponse;
    return {
      id: credential.id,
      clientDataJSON: toBase64Url(response.clientDataJSON),
      attestationObject: toBase64Url(response.attestationObject),
      // Older browsers do not say how the authenticator is reached.
      ...(typeof response.getTransports === "function" ? { transports: response.getTransports() } : {}),
    };
  } catch (error) {
    throw problemOf(error);
  }
}

// Has the browser answer the challenge of a sign-in with one of the account's passkeys.
export async function answerWithPasskey(
  options: PasskeyRequestOptions,
  signal: AbortSignal,
): Promise<PasskeyAssertion> {
  try {
    const credential = (await navigator.credentials.get({
      publicKey: requestOptions(options),
      signal,
    })) as PublicKeyCredential | null;
    if (credential === null) {
      throw new PasskeyError("failed");
    }
    const response = credential.response as AuthenticatorAssertionResponse;
    return {
      id: credential.id,
      clientDataJSON: toBase64Url(response.clientDataJSON),
      authenticatorData: toBase64Url(response.authenticatorData),
      signature: toBase64Url(response.signature),
      ...(response.userHandle === null ? {} : { userHandle: toBase64Url(response.userHandle) }),
    };
  } catch (error) {
    throw problemOf(error);
  }
}
