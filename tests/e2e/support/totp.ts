import { createHmac } from "node:crypto";
import { expect } from "@playwright/test";

// One-time codes as authenticator apps make them, after RFC 6238 with the defaults Keycloak and Nacho share: HMAC-SHA1,
// six digits, 30 seconds.
export const CODE_PERIOD_MS = 30_000;

/**
 * An authenticator app with a one-time code set up for an account. The sign-in takes each code once, so it remembers
 * the 30 seconds whose code it entered last.
 */
export interface Authenticator {
  secret: string;
  usedPeriod: number;
}

export function currentPeriod(): number {
  return Math.floor(Date.now() / CODE_PERIOD_MS);
}

/** The code of the secret, given in base32 (RFC 4648), for the 30 seconds numbered `period`. */
export function oneTimeCode(secret: string, period: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replaceAll(/[\s=]/g, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const key: number[] = [];
  for (let start = 0; start + 8 <= bits.length; start += 8) {
    key.push(Number.parseInt(bits.slice(start, start + 8), 2));
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(period));
  const hmac = createHmac("sha1", Buffer.from(key)).update(counter).digest();
  const offset = (hmac.at(-1) ?? 0) & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

/** The authenticator's code once a new one comes: a code counts once. */
export async function nextOneTimeCode(authenticator: Authenticator): Promise<string> {
  await expect
    .poll(currentPeriod, {
      message: "the next one-time code does not come",
      timeout: CODE_PERIOD_MS + 5_000,
      intervals: [1_000],
    })
    .toBeGreaterThan(authenticator.usedPeriod);
  authenticator.usedPeriod = currentPeriod();
  return oneTimeCode(authenticator.secret, authenticator.usedPeriod);
}

/** A code the sign-in refuses: none of those of the periods it accepts around the current one. */
export function wrongOneTimeCode(authenticator: Authenticator): string {
  const accepted = [-1, 0, 1, 2].map((offset) => oneTimeCode(authenticator.secret, currentPeriod() + offset));
  return ["000000", "111111", "222222", "333333", "444444"].find((code) => !accepted.includes(code)) ?? "";
}
