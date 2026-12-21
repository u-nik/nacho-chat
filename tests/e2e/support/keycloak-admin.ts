import { randomUUID } from "node:crypto";
import type { Person } from "./keycloak.ts";
import { unique } from "./unique.ts";

// An external sign-in provider, as Google and Microsoft are: a second realm of the same Keycloak that the realm
// of Nacho talks to over OpenID Connect. The tests set it up through the admin API and remove it again;
// `task test:e2e` passes the credentials through from the cluster.
//
// The admin API goes through the `fetch` of Node and not through Playwright: that way neither password nor token
// ends up in a trace, in the report or in an error message.
const AUTH_ORIGIN = process.env.NACHO_E2E_AUTH_ORIGIN ?? "https://auth.nacho.localhost:8443";
// Keycloak reaches itself inside the cluster at this address (.infra/templates/keycloak.yaml).
const AUTH_INTERNAL = process.env.NACHO_E2E_AUTH_INTERNAL ?? "http://nacho-keycloak:8080";
// The realm of the local cluster (.infra/values.yaml).
const REALM = "nacho";
const BROKER_CLIENT = "nacho-broker";
// Everything this file creates in Keycloak starts with this, so a later run can spot what an aborted run left behind.
const PREFIX = "e2e-";
// A leftover is whatever is older than any run that can still be running; the names carry the time from `unique()`.
const LEFTOVER_AGE_MS = 60 * 60 * 1000;
// The token of Keycloak for the admin API is valid for one minute; after half of that, the next call fetches a new one.
const TOKEN_MAX_AGE_MS = 30_000;
// A link that expires: valid for one second. Keycloak counts whole seconds and holds a link valid through its last one;
// three seconds after the call, it has expired for sure.
const SHORT_LINK_LIFESPAN_S = 1;
const SHORT_LINK_EXPIRED_AFTER_MS = 3_000;

const username = process.env.NACHO_E2E_KEYCLOAK_ADMIN_USERNAME ?? "";
const password = process.env.NACHO_E2E_KEYCLOAK_ADMIN_PASSWORD ?? "";

/** Whether the run has access to the admin API of Keycloak. Without it no provider can be set up. */
// Only where Keycloak signs people in (NACHO_E2E_SIGN_IN, support/sign-in.ts): without it there is no admin API.
export const adminAccess = process.env.NACHO_E2E_SIGN_IN === "keycloak" && username !== "" && password !== "";

export interface Provider {
  /** The realm that holds the accounts of the provider. */
  realm: string;
  /** Alias under which Keycloak trusts the addresses of the provider, as with Google. */
  trusted: string;
  /** Alias under which Keycloak has the address confirmed itself, as with Microsoft. */
  untrusted: string;
  /**
   * Alias with trust in the addresses that creates no accounts, as Google and Microsoft do when an installation has
   * registration off (flow "nacho link existing account", .infra/templates/keycloak-realm.yaml).
   */
  linkOnly: string;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

let token: { value: string; fetchedAt: number } | undefined;

// The errors name method, path and status, never headers or body of the request.
async function send(method: Method, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, method });
  } catch {
    throw new Error(`Keycloak is not reachable: ${method} ${new URL(url).pathname}`);
  }
}

async function accessToken(): Promise<string> {
  if (token !== undefined && Date.now() - token.fetchedAt < TOKEN_MAX_AGE_MS) {
    return token.value;
  }
  const fetchedAt = Date.now();
  const response = await send("POST", `${AUTH_ORIGIN}/realms/master/protocol/openid-connect/token`, {
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username, password }),
  });
  if (!response.ok) {
    throw new Error(`Keycloak issues no token for the admin API: ${response.status}`);
  }
  const body = (await response.json()) as { access_token: string };
  token = { value: body.access_token, fetchedAt };
  return token.value;
}

async function admin(method: Method, path: string, data?: unknown): Promise<Response> {
  return send(method, `${AUTH_ORIGIN}/admin${path}`, {
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      ...(data === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}

async function create(path: string, data: unknown): Promise<void> {
  const response = await admin("POST", path, data);
  if (!response.ok) {
    throw new Error(`Keycloak admin API: POST ${path} responds with ${response.status}`);
  }
}

async function list<T>(path: string): Promise<T[]> {
  const response = await admin("GET", path);
  if (!response.ok) {
    throw new Error(`Keycloak admin API: GET ${path} responds with ${response.status}`);
  }
  return (await response.json()) as T[];
}

/** Removes what exists; what is already missing is not an error. Returns what could not be removed. */
async function remove(paths: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const path of paths) {
    try {
      const response = await admin("DELETE", path);
      if (!response.ok && response.status !== 404) {
        failed.push(`${path} (${response.status})`);
      }
    } catch {
      failed.push(`${path} (not reachable)`);
    }
  }
  return failed;
}

function identityProviderPath(alias: string): string {
  return `/realms/${REALM}/identity-provider/instances/${alias}`;
}

function identityProvider(
  realm: string,
  alias: string,
  secret: string,
  { trustEmail, firstBrokerLogin = "first broker login" }: { trustEmail: boolean; firstBrokerLogin?: string },
) {
  const endpoints = `/realms/${realm}/protocol/openid-connect`;
  return {
    alias,
    displayName: alias,
    providerId: "oidc",
    enabled: true,
    trustEmail,
    storeToken: false,
    firstBrokerLoginFlowAlias: firstBrokerLogin,
    config: {
      clientId: BROKER_CLIENT,
      clientSecret: secret,
      clientAuthMethod: "client_secret_post",
      issuer: `${AUTH_ORIGIN}/realms/${realm}`,
      // The browser goes to the sign-in; Keycloak queries everything else itself.
      authorizationUrl: `${AUTH_ORIGIN}${endpoints}/auth`,
      tokenUrl: `${AUTH_INTERNAL}${endpoints}/token`,
      userInfoUrl: `${AUTH_INTERNAL}${endpoints}/userinfo`,
      jwksUrl: `${AUTH_INTERNAL}${endpoints}/certs`,
      validateSignature: "true",
      useJwksUrl: "true",
      defaultScope: "openid email profile",
      syncMode: "IMPORT",
    },
  };
}

/** The names of a provider that exists only for this run. Nothing is created by this yet. */
export function newProvider(): Provider {
  const id = unique();
  return {
    realm: `${PREFIX}${id}`,
    trusted: `${PREFIX}${id}-trusted`,
    untrusted: `${PREFIX}${id}-untrusted`,
    linkOnly: `${PREFIX}${id}-link-only`,
  };
}

/**
 * Sets up the provider, once with and once without trust in its addresses, and once without creating accounts. If a
 * step fails, `removeProvider` also removes what is half done.
 */
export async function setUpProvider(provider: Provider): Promise<void> {
  const secret = randomUUID();
  await create("/realms", {
    realm: provider.realm,
    enabled: true,
    clients: [
      {
        clientId: BROKER_CLIENT,
        secret,
        publicClient: false,
        standardFlowEnabled: true,
        redirectUris: [provider.trusted, provider.untrusted, provider.linkOnly].map(
          (alias) => `${AUTH_ORIGIN}/realms/${REALM}/broker/${alias}/endpoint`,
        ),
      },
    ],
  });
  const instances = `/realms/${REALM}/identity-provider/instances`;
  await create(instances, identityProvider(provider.realm, provider.trusted, secret, { trustEmail: true }));
  await create(instances, identityProvider(provider.realm, provider.untrusted, secret, { trustEmail: false }));
  await create(
    instances,
    identityProvider(provider.realm, provider.linkOnly, secret, {
      trustEmail: true,
      firstBrokerLogin: "nacho link existing account",
    }),
  );
}

/**
 * Removes the provider again, as far as it was created, and tries every part. The accounts created through it stay,
 * like those of all other tests.
 */
export async function removeProvider(provider: Provider): Promise<void> {
  const failed = await remove([
    identityProviderPath(provider.trusted),
    identityProviderPath(provider.untrusted),
    identityProviderPath(provider.linkOnly),
    `/realms/${provider.realm}`,
  ]);
  if (failed.length > 0) {
    throw new Error(`The provider of the run could not be removed completely: ${failed.join(", ")}`);
  }
}

/** Whether the name comes from a run that ended long ago; another run against the same cluster keeps its provider. */
function isLeftover(name: string): boolean {
  if (!name.startsWith(PREFIX)) {
    return false;
  }
  const createdAt = Number.parseInt(name.slice(PREFIX.length).split("-")[0] ?? "", 36);
  return Number.isFinite(createdAt) && Date.now() - createdAt > LEFTOVER_AGE_MS;
}

/** Removes the providers of earlier runs that did not get to clean up, for example after an aborted job. */
export async function removeLeftovers(): Promise<void> {
  const providers = await list<{ alias: string }>(`/realms/${REALM}/identity-provider/instances`);
  const realms = await list<{ realm: string }>("/realms?briefRepresentation=true");
  const failed = await remove([
    ...providers.filter(({ alias }) => isLeftover(alias)).map(({ alias }) => identityProviderPath(alias)),
    ...realms.filter(({ realm }) => isLeftover(realm)).map(({ realm }) => `/realms/${realm}`),
  ]);
  if (failed.length > 0) {
    throw new Error(`Leftovers of earlier runs could not be removed: ${failed.join(", ")}`);
  }
}

/**
 * Creates an account for the person at the provider. `emailVerified` is what the provider reports about their address.
 */
export async function createProviderAccount(
  provider: Provider,
  person: Person,
  { emailVerified = true }: { emailVerified?: boolean } = {},
): Promise<void> {
  // Providers deliver first and last name separately; Keycloak puts the name together from them.
  const [firstName = "", ...rest] = person.name.split(" ");
  await create(`/realms/${provider.realm}/users`, {
    username: person.email,
    email: person.email,
    firstName,
    lastName: rest.join(" "),
    enabled: true,
    emailVerified,
    credentials: [{ type: "password", value: person.password, temporary: false }],
  });
}

/** Creates an account for the person in the realm of Nacho, with a confirmed address and without a password. */
export async function createAccount(person: Person): Promise<void> {
  await create(`/realms/${REALM}/users`, {
    username: person.email,
    email: person.email,
    enabled: true,
    emailVerified: true,
  });
}

/**
 * Has Keycloak send the person an email with a link to set a password that is valid for one second, the way an admin
 * sends one, and returns once its time has run out: a link from an email that has expired, without waiting the realm's
 * 30 minutes.
 */
export async function sendExpiringLink(person: Person): Promise<void> {
  const path = `/realms/${REALM}/users/${await accountId(person)}/execute-actions-email`;
  const response = await admin("PUT", `${path}?lifespan=${SHORT_LINK_LIFESPAN_S}`, ["UPDATE_PASSWORD"]);
  if (!response.ok) {
    throw new Error(`Keycloak admin API: PUT ${path} responds with ${response.status}`);
  }
  await new Promise((resolve) => setTimeout(resolve, SHORT_LINK_EXPIRED_AFTER_MS));
}

/** Has Keycloak ask the person to set up a one-time code at the next sign-in, as an admin can. */
export async function requireOneTimeCode(person: Person): Promise<void> {
  const path = `/realms/${REALM}/users/${await accountId(person)}`;
  const found = await admin("GET", path);
  if (!found.ok) {
    throw new Error(`Keycloak admin API: GET ${path} responds with ${found.status}`);
  }
  // Keycloak takes the account as it is sent, also the list of actions: it goes back whole, the action added to those
  // that are still pending.
  const account = (await found.json()) as { requiredActions?: string[] };
  const requiredActions = [...new Set([...(account.requiredActions ?? []), "CONFIGURE_TOTP"])];
  const response = await admin("PUT", path, { ...account, requiredActions });
  if (!response.ok) {
    throw new Error(`Keycloak admin API: PUT ${path} responds with ${response.status}`);
  }
}

/** The ID of the person's account in the realm of Nacho. */
async function accountId(person: Person): Promise<string> {
  const users = await list<{ id: string }>(
    `/realms/${REALM}/users?${new URLSearchParams({ email: person.email, exact: "true" })}`,
  );
  const [user] = users;
  if (user === undefined) {
    throw new Error("Keycloak does not know the person");
  }
  return user.id;
}

/** Whether the realm of Nacho has an account for the address of the person. */
export async function accountExists(person: Person): Promise<boolean> {
  const users = await list<{ id: string }>(
    `/realms/${REALM}/users?${new URLSearchParams({ email: person.email, exact: "true" })}`,
  );
  return users.length > 0;
}

/** How the realm of Nacho handles events: whether it stores them and which listeners it passes them to. */
export async function realmEvents(): Promise<{ eventsEnabled: boolean; eventsListeners: string[] }> {
  const path = `/realms/${REALM}/events/config`;
  const response = await admin("GET", path);
  if (!response.ok) {
    throw new Error(`Keycloak admin API: GET ${path} responds with ${response.status}`);
  }
  return (await response.json()) as { eventsEnabled: boolean; eventsListeners: string[] };
}

/** The errors of the failed sign-ins that Keycloak has stored for the person. */
export async function signInErrors(person: Person): Promise<string[]> {
  const events = await list<{ error?: string }>(
    `/realms/${REALM}/events?${new URLSearchParams({ type: "LOGIN_ERROR", user: await accountId(person) })}`,
  );
  return events.map((event) => event.error ?? "");
}
