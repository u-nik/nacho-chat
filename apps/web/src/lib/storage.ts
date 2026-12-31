// The only place that uses Web Storage: only what is tied to the device or tab; the person's settings belong in the
// API.
const PREFIX = "nacho-";

export type SessionKey = "login-redirect-at" | "reload-at" | "texts-reload-at";

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    // The browser may deny access (privacy settings).
    return null;
  }
}

export function readSessionNumber(key: SessionKey): number | null {
  const raw = sessionStore()?.getItem(PREFIX + key);
  if (raw == null) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function writeSessionNumber(key: SessionKey, value: number): void {
  try {
    sessionStore()?.setItem(PREFIX + key, String(value));
  } catch {
    // Full or blocked storage: the value is only a brake against loops and may be missing.
  }
}

// What the person chose on the page that connects an application, for when api leads back to it (connect-application.ts).
// And the secret of a link from an email, while the person signs in at a provider to confirm it
// (use-identity-link-secret.ts). Signing out in this tab deletes both (clearAccountStorage).
export type SessionTextKey = "connect-choice" | "identity-link";

export function readSessionText(key: SessionTextKey): string | null {
  return sessionStore()?.getItem(PREFIX + key) ?? null;
}

export function writeSessionText(key: SessionTextKey, value: string): void {
  try {
    sessionStore()?.setItem(PREFIX + key, value);
  } catch {
    // Full or blocked storage: the page then asks from the beginning.
  }
}

export function clearSession(key: SessionKey | SessionTextKey): void {
  sessionStore()?.removeItem(PREFIX + key);
}

// Values remembered on the device per account; signing out deletes them (clearAccountStorage). After the colon is what
// the value belongs to: a Space's slug or ID, a conversation's ID.
export type AccountKey =
  | "last-space"
  | `space-id:${string}`
  | `last-conversation:${string}`
  // The direct message opened last in a Space: the view with all of them opens there (directs.ts).
  | `last-direct:${string}`
  | `draft:${string}`
  // For how long the next message of a composer is readable, if it deletes itself (self-deleting-store.ts).
  | `self-deleting:${string}`
  | `panels:${string}`
  // The statuses the person gave themselves in a Space last (custom-status.ts).
  | `recent-statuses:${string}`
  | "hotkeys"
  // Whether this device syncs its keyboard shortcuts with the account (hotkeys.ts).
  | "hotkeys-sync"
  | "notification-prompt"
  // The sidebar's width in pixels (sidebar-width.ts).
  | "sidebar-width"
  // The colors applied last, which index.html applies before the first paint (appearance.ts).
  | "theme";

function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    // The browser may deny access (privacy settings).
    return null;
  }
}

function accountPrefix(accountId: string): string {
  return `${PREFIX}${accountId}-`;
}

// The key in Web Storage, as a `storage` event from another tab names it.
export function accountStorageKey(accountId: string, key: AccountKey): string {
  return accountPrefix(accountId) + key;
}

export function readAccountValue(accountId: string, key: AccountKey): string | null {
  return localStore()?.getItem(accountPrefix(accountId) + key) ?? null;
}

// The account's values whose key begins with `prefix`, by the rest of their key.
export function accountValues(accountId: string, prefix: "draft:"): [string, string][] {
  const store = localStore();
  if (store === null) {
    return [];
  }
  const start = accountPrefix(accountId) + prefix;
  const keys = Array.from({ length: store.length }, (_, index) => store.key(index));
  return keys.flatMap((key): [string, string][] => {
    const value = key?.startsWith(start) ? store.getItem(key) : null;
    return key === null || value === null ? [] : [[key.slice(start.length), value]];
  });
}

export function writeAccountValue(accountId: string, key: AccountKey, value: string): void {
  try {
    localStore()?.setItem(accountPrefix(accountId) + key, value);
  } catch {
    // Full or blocked storage: the value is a convenience and may be missing.
  }
}

export function removeAccountValue(accountId: string, key: AccountKey): void {
  localStore()?.removeItem(accountPrefix(accountId) + key);
}

// Nobody has checked what is stored on the device: only an object of numbers counts as widths. Anything else is treated
// as if nothing were there.
export function storedLayout(stored: string | null): string | null {
  if (stored === null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    return Object.values(value).every((size) => typeof size === "number" && Number.isFinite(size)) ? stored : null;
  } catch {
    return null;
  }
}

// The widths of resizable columns: `react-resizable-panels` reads and writes them under its own keys; here they sit
// after `panels:` among the account's values. The library reads them unchecked: a broken value would otherwise take the
// view down with it on every load.
export function panelStorage(accountId: string): Pick<Storage, "getItem" | "setItem"> {
  return {
    getItem: (key) => storedLayout(readAccountValue(accountId, `panels:${key}`)),
    setItem: (key, value) => writeAccountValue(accountId, `panels:${key}`, value),
  };
}

// Which account was last signed in on this device: with it, startup knows what it has remembered for this account even
// before the first response.
const DEVICE_ACCOUNT_KEY = `${PREFIX}account`;

export function readDeviceAccount(): string | null {
  return localStore()?.getItem(DEVICE_ACCOUNT_KEY) ?? null;
}

export function writeDeviceAccount(accountId: string): void {
  try {
    localStore()?.setItem(DEVICE_ACCOUNT_KEY, accountId);
  } catch {
    // Full or blocked storage: startup then asks without a hint about the Space.
  }
}

export function clearAccountStorage(accountId: string): void {
  clearSession("connect-choice");
  clearSession("identity-link");
  const store = localStore();
  if (store === null) {
    return;
  }
  const prefix = accountPrefix(accountId);
  const keys = Array.from({ length: store.length }, (_, index) => store.key(index));
  for (const key of keys) {
    if (key?.startsWith(prefix)) {
      store.removeItem(key);
    }
  }
  if (store.getItem(DEVICE_ACCOUNT_KEY) === accountId) {
    store.removeItem(DEVICE_ACCOUNT_KEY);
  }
}
