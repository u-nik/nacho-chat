import { type CDPSession, expect, type Page } from "@playwright/test";
import type { Person } from "./person.ts";

/** A device with a fingerprint reader that belongs to one page (Chromium's virtual authenticator). */
export interface VirtualAuthenticator {
  session: CDPSession;
  id: string;
}

/** Gives the page a device that makes passkeys and answers with them, as if the person always put the finger on it. */
export async function addAuthenticator(page: Page): Promise<VirtualAuthenticator> {
  const session = await page.context().newCDPSession(page);
  await session.send("WebAuthn.enable");
  const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { session, id: authenticatorId };
}

/** Whether the person answers the device at once, or leaves it waiting. */
export async function answerAtOnce({ session, id }: VirtualAuthenticator, enabled: boolean): Promise<void> {
  await session.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: id, enabled });
}

/** Sets the counter of the device's only passkey back, as a copy of the passkey would have it. */
export async function resetCounter({ session, id }: VirtualAuthenticator): Promise<void> {
  const { credentials } = await session.send("WebAuthn.getCredentials", { authenticatorId: id });
  expect(credentials).toHaveLength(1);
  await session.send("WebAuthn.clearCredentials", { authenticatorId: id });
  for (const credential of credentials) {
    expect(credential.signCount).toBeGreaterThan(1);
    await session.send("WebAuthn.addCredential", { authenticatorId: id, credential: { ...credential, signCount: 0 } });
  }
}

/** Fills in the dialog "Add a passkey" on the profile page and sends it; the device answers on its own. */
export async function submitPasskey(page: Page, person: Person, name: string): Promise<void> {
  await page.getByTestId("passkey-add").click();
  const dialog = page.getByTestId("passkey-add-dialog");
  await dialog.getByTestId("passkey-name-input").fill(name);
  await dialog.getByTestId("passkey-add-password").fill(person.password);
  await dialog.getByTestId("passkey-add-submit").click();
}
