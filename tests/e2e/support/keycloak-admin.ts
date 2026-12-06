import { randomUUID } from "node:crypto";
import type { Person } from "./keycloak.ts";
import { unique } from "./unique.ts";

// Ein fremder Anbieter für die Anmeldung, wie Google und Microsoft es sind: ein zweiter Realm desselben
// Keycloak, den der Realm von Nacho über OpenID Connect anspricht. Die Tests richten ihn über die Admin-API
// ein und räumen ihn wieder ab; den Zugang reicht `task test:e2e` aus dem Cluster durch.
//
// Die Admin-API läuft über `fetch` von Node und nicht über Playwright: So stehen weder Passwort noch Token in
// einem Trace, im Bericht oder in einer Fehlermeldung.
const AUTH_ORIGIN = process.env.NACHO_E2E_AUTH_ORIGIN ?? "https://auth.nacho.localhost:8443";
// Unter dieser Adresse erreicht Keycloak sich selbst im Cluster (.infra/templates/keycloak.yaml).
const AUTH_INTERNAL = process.env.NACHO_E2E_AUTH_INTERNAL ?? "http://nacho-keycloak:8080";
// Der Realm des lokalen Clusters (.infra/values.yaml).
const REALM = "nacho";
const BROKER_CLIENT = "nacho-broker";
// So beginnt alles, was diese Datei in Keycloak anlegt; daran erkennt ein späterer Lauf die Reste eines abgebrochenen.
const PREFIX = "e2e-";
// Ein Rest ist, was älter ist als jeder Lauf, der noch laufen kann; die Namen tragen den Zeitpunkt aus `unique()`.
const LEFTOVER_AGE_MS = 60 * 60 * 1000;
// Keycloaks Token für die Admin-API gilt eine Minute; nach der Hälfte holt sich der nächste Aufruf ein neues.
const TOKEN_MAX_AGE_MS = 30_000;

const username = process.env.NACHO_E2E_KEYCLOAK_ADMIN_USERNAME ?? "";
const password = process.env.NACHO_E2E_KEYCLOAK_ADMIN_PASSWORD ?? "";

/** Ob der Lauf einen Zugang zur Admin-API von Keycloak hat. Ohne ihn lässt sich kein Anbieter einrichten. */
export const adminAccess = username !== "" && password !== "";

export interface Provider {
  /** Der Realm, in dem die Konten des Anbieters liegen. */
  realm: string;
  /** Alias, unter dem Keycloak den Adressen des Anbieters vertraut, wie bei Google. */
  trusted: string;
  /** Alias, unter dem Keycloak die Adresse selbst bestätigen lässt, wie bei Microsoft. */
  untrusted: string;
}

type Method = "GET" | "POST" | "DELETE";

let token: { value: string; fetchedAt: number } | undefined;

// Die Fehler nennen Methode, Pfad und Status, nie Köpfe oder Körper der Anfrage.
async function send(method: Method, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, method });
  } catch {
    throw new Error(`Keycloak ist nicht erreichbar: ${method} ${new URL(url).pathname}`);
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
    throw new Error(`Keycloak gibt kein Token für die Admin-API heraus: ${response.status}`);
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
    throw new Error(`Admin-API von Keycloak: POST ${path} antwortet mit ${response.status}`);
  }
}

async function list<T>(path: string): Promise<T[]> {
  const response = await admin("GET", path);
  if (!response.ok) {
    throw new Error(`Admin-API von Keycloak: GET ${path} antwortet mit ${response.status}`);
  }
  return (await response.json()) as T[];
}

/** Entfernt, was es gibt; was schon fehlt, ist kein Fehler. Liefert, was sich nicht entfernen ließ. */
async function remove(paths: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const path of paths) {
    try {
      const response = await admin("DELETE", path);
      if (!response.ok && response.status !== 404) {
        failed.push(`${path} (${response.status})`);
      }
    } catch {
      failed.push(`${path} (nicht erreichbar)`);
    }
  }
  return failed;
}

function identityProviderPath(alias: string): string {
  return `/realms/${REALM}/identity-provider/instances/${alias}`;
}

function identityProvider(realm: string, alias: string, secret: string, trustEmail: boolean) {
  const endpoints = `/realms/${realm}/protocol/openid-connect`;
  return {
    alias,
    displayName: alias,
    providerId: "oidc",
    enabled: true,
    trustEmail,
    storeToken: false,
    firstBrokerLoginFlowAlias: "first broker login",
    config: {
      clientId: BROKER_CLIENT,
      clientSecret: secret,
      clientAuthMethod: "client_secret_post",
      issuer: `${AUTH_ORIGIN}/realms/${realm}`,
      // Zur Anmeldung geht der Browser, alles Weitere fragt Keycloak selbst ab.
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

/** Die Namen eines Anbieters, den es nur für diesen Lauf gibt. Angelegt ist damit noch nichts. */
export function newProvider(): Provider {
  const id = unique();
  return { realm: `${PREFIX}${id}`, trusted: `${PREFIX}${id}-trusted`, untrusted: `${PREFIX}${id}-untrusted` };
}

/**
 * Richtet den Anbieter ein, einmal mit und einmal ohne Vertrauen in seine Adressen. Scheitert ein Schritt, räumt
 * `removeProvider` auch das Halbfertige ab.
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
        redirectUris: [provider.trusted, provider.untrusted].map(
          (alias) => `${AUTH_ORIGIN}/realms/${REALM}/broker/${alias}/endpoint`,
        ),
      },
    ],
  });
  const instances = `/realms/${REALM}/identity-provider/instances`;
  await create(instances, identityProvider(provider.realm, provider.trusted, secret, true));
  await create(instances, identityProvider(provider.realm, provider.untrusted, secret, false));
}

/**
 * Entfernt den Anbieter wieder, so weit er angelegt ist, und versucht jeden Teil. Die Accounts, die über ihn
 * entstanden sind, bleiben wie die aller anderen Tests.
 */
export async function removeProvider(provider: Provider): Promise<void> {
  const failed = await remove([
    identityProviderPath(provider.trusted),
    identityProviderPath(provider.untrusted),
    `/realms/${provider.realm}`,
  ]);
  if (failed.length > 0) {
    throw new Error(`Der Anbieter des Laufs ließ sich nicht ganz abräumen: ${failed.join(", ")}`);
  }
}

/** Ob der Name von einem Lauf stammt, der längst vorbei ist; ein anderer Lauf gegen denselben Cluster behält seinen Anbieter. */
function isLeftover(name: string): boolean {
  if (!name.startsWith(PREFIX)) {
    return false;
  }
  const createdAt = Number.parseInt(name.slice(PREFIX.length).split("-")[0] ?? "", 36);
  return Number.isFinite(createdAt) && Date.now() - createdAt > LEFTOVER_AGE_MS;
}

/** Entfernt die Anbieter früherer Läufe, die nicht mehr zum Aufräumen kamen, etwa nach einem abgebrochenen Job. */
export async function removeLeftovers(): Promise<void> {
  const providers = await list<{ alias: string }>(`/realms/${REALM}/identity-provider/instances`);
  const realms = await list<{ realm: string }>("/realms?briefRepresentation=true");
  const failed = await remove([
    ...providers.filter(({ alias }) => isLeftover(alias)).map(({ alias }) => identityProviderPath(alias)),
    ...realms.filter(({ realm }) => isLeftover(realm)).map(({ realm }) => `/realms/${realm}`),
  ]);
  if (failed.length > 0) {
    throw new Error(`Reste früherer Läufe ließen sich nicht abräumen: ${failed.join(", ")}`);
  }
}

/** Legt beim Anbieter ein Konto für die Person an. `emailVerified` ist, was der Anbieter über ihre Adresse meldet. */
export async function createProviderAccount(
  provider: Provider,
  person: Person,
  { emailVerified = true }: { emailVerified?: boolean } = {},
): Promise<void> {
  // Anbieter liefern Vor- und Nachnamen getrennt; Keycloak setzt daraus den Namen zusammen.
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

/** Wie der Realm von Nacho mit Ereignissen umgeht: ob er sie speichert und welchen Listenern er sie gibt. */
export async function realmEvents(): Promise<{ eventsEnabled: boolean; eventsListeners: string[] }> {
  const path = `/realms/${REALM}/events/config`;
  const response = await admin("GET", path);
  if (!response.ok) {
    throw new Error(`Admin-API von Keycloak: GET ${path} antwortet mit ${response.status}`);
  }
  return (await response.json()) as { eventsEnabled: boolean; eventsListeners: string[] };
}

/** Die Fehler der gescheiterten Anmeldungen, die Keycloak zur Person gespeichert hat. */
export async function signInErrors(person: Person): Promise<string[]> {
  const users = await list<{ id: string }>(
    `/realms/${REALM}/users?${new URLSearchParams({ email: person.email, exact: "true" })}`,
  );
  const [user] = users;
  if (user === undefined) {
    throw new Error("Keycloak kennt die Person nicht");
  }
  const events = await list<{ error?: string }>(
    `/realms/${REALM}/events?${new URLSearchParams({ type: "LOGIN_ERROR", user: user.id })}`,
  );
  return events.map((event) => event.error ?? "");
}
