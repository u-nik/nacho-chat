import { expect, type Page } from "@playwright/test";
import type { Person } from "./person.ts";

// The identity provider of the browser tests (dev/scripts/provider-keycloak.sh): a Keycloak with the realm e2e. The local
// cluster names it twice, trusted ("keycloak") and not ("keycloak-untrusted", dev/values.providers.yaml); the
// installation of task test:install:keycloak names it once, as its only way in
// (tests/chart/install/keycloak-provider.yaml). Its pages carry Keycloak's fixed IDs; the tests create its people
// through its admin API.
const PROVIDER_ORIGIN = "https://auth.nacho.localhost:8443/auth";
const REALM = "e2e";
const TOKEN_MAX_AGE_MS = 30_000;
const username = process.env.NACHO_E2E_KEYCLOAK_ADMIN_USERNAME ?? "";
const password = process.env.NACHO_E2E_KEYCLOAK_ADMIN_PASSWORD ?? "";

/** Whether the installation names the provider (task test:e2e passes it on). */
export const providerRuns = process.env.NACHO_E2E_PROVIDER === "keycloak";

/** Whether only the provider signs people in, without a password of Nacho's own (task test:install:keycloak). */
export const onlyProvider = process.env.NACHO_E2E_SIGN_IN === "provider";

/** Whether the tests reach the provider's admin API, where it runs (task test:e2e). */
export const providerAccess = providerRuns && username !== "" && password !== "";

/** The provider's IDs in the values, and the names of its buttons. */
export const TRUSTED = { id: "keycloak", name: "Keycloak" };
export const UNTRUSTED = { id: "keycloak-untrusted", name: "Keycloak (untrusted)" };

let token: { value: string; fetchedAt: number } | undefined;

async function accessToken(): Promise<string> {
  if (token !== undefined && Date.now() - token.fetchedAt < TOKEN_MAX_AGE_MS) {
    return token.value;
  }
  const fetchedAt = Date.now();
  const response = await fetch(`${PROVIDER_ORIGIN}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username, password }),
  });
  if (!response.ok) {
    throw new Error(`The provider issues no token for its admin API: ${response.status}`);
  }
  token = { value: ((await response.json()) as { access_token: string }).access_token, fetchedAt };
  return token.value;
}

async function admin(method: "GET" | "POST" | "DELETE", path: string, data?: unknown): Promise<Response> {
  const response = await fetch(`${PROVIDER_ORIGIN}/admin/realms/${REALM}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      ...(data === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    throw new Error(`The provider's admin API: ${method} ${path} responds with ${response.status}`);
  }
  return response;
}

/** Creates the person at the provider, with the address confirmed there or not. Their name is the person's. */
export async function createAtProvider(
  person: Person,
  { confirmed = true }: { confirmed?: boolean } = {},
): Promise<void> {
  const [firstName, ...rest] = person.name.split(" ");
  await admin("POST", "/users", {
    username: person.email,
    email: person.email,
    emailVerified: confirmed,
    enabled: true,
    firstName,
    lastName: rest.join(" "),
    credentials: [{ type: "password", value: person.password, temporary: false }],
  });
}

async function userId(person: Person): Promise<string> {
  const response = await admin("GET", `/users?email=${encodeURIComponent(person.email)}&exact=true`);
  const [user] = (await response.json()) as { id: string }[];
  if (user === undefined) {
    throw new Error("The person is not at the provider");
  }
  return user.id;
}

/** Ends every session of the person at the provider; it reports them to Nacho through the back channel. */
export async function endAtProvider(person: Person): Promise<void> {
  await admin("POST", `/users/${await userId(person)}/logout`);
}

/** Removes the person from the provider. */
export async function removeFromProvider(person: Person): Promise<void> {
  await admin("DELETE", `/users/${await userId(person)}`);
}

/** Takes the button of a provider on Nacho's sign-in page that the page is on. */
export async function chooseProvider(page: Page, provider: { id: string }): Promise<void> {
  await page.getByTestId(`provider-${provider.id}`).click();
}

/** Signs in on the provider's page, which the page is on. */
export async function signInAtProvider(page: Page, person: Person): Promise<void> {
  await expect(page).toHaveURL(/\/auth\/realms\/e2e\//);
  await page.locator("#username").fill(person.email);
  await page.locator("#password").fill(person.password);
  await page.locator("#kc-login").click();
}
