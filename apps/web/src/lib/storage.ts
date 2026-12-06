// Einzige Stelle mit Web Storage: nur was am Gerät oder Tab hängt; Einstellungen der Person gehören in die API.
const PREFIX = "nacho-";

export type SessionKey = "login-redirect-at" | "reload-at";

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    // Der Browser kann den Zugriff verweigern (Datenschutzeinstellungen).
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
    // Voller oder gesperrter Speicher: Der Wert ist nur eine Bremse gegen Schleifen und darf fehlen.
  }
}

export function clearSession(key: SessionKey): void {
  sessionStore()?.removeItem(PREFIX + key);
}

// Am Gerät gemerkte Werte je Account; Abmelden löscht sie (clearAccountStorage). Hinter dem Doppelpunkt steht, wozu der Wert gehört: der Kurzname oder die Kennung eines Space, die Kennung einer Konversation.
export type AccountKey =
  | "last-space"
  | `space-id:${string}`
  | `last-conversation:${string}`
  | `draft:${string}`
  | `panels:${string}`
  | "hotkeys"
  | "notification-prompt";

function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    // Der Browser kann den Zugriff verweigern (Datenschutzeinstellungen).
    return null;
  }
}

function accountPrefix(accountId: string): string {
  return `${PREFIX}${accountId}-`;
}

export function readAccountValue(accountId: string, key: AccountKey): string | null {
  return localStore()?.getItem(accountPrefix(accountId) + key) ?? null;
}

export function writeAccountValue(accountId: string, key: AccountKey, value: string): void {
  try {
    localStore()?.setItem(accountPrefix(accountId) + key, value);
  } catch {
    // Voller oder gesperrter Speicher: Der Wert ist eine Bequemlichkeit und darf fehlen.
  }
}

export function removeAccountValue(accountId: string, key: AccountKey): void {
  localStore()?.removeItem(accountPrefix(accountId) + key);
}

// Was am Gerät liegt, hat niemand geprüft: Als Breiten gilt nur ein Objekt aus Zahlen. Alles andere ist, als läge nichts da.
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

// Die Breiten verstellbarer Spalten: `react-resizable-panels` liest und schreibt sie unter eigenen Schlüsseln; hier stehen sie hinter `panels:` bei den Werten des Accounts. Die Bibliothek liest ungeprüft: Ein kaputter Wert risse sonst bei jedem Laden die Ansicht mit.
export function panelStorage(accountId: string): Pick<Storage, "getItem" | "setItem"> {
  return {
    getItem: (key) => storedLayout(readAccountValue(accountId, `panels:${key}`)),
    setItem: (key, value) => writeAccountValue(accountId, `panels:${key}`, value),
  };
}

// Welcher Account an diesem Gerät zuletzt angemeldet war: Damit weiß der Start schon vor der ersten Antwort, was er für diesen Account gemerkt hat.
const DEVICE_ACCOUNT_KEY = `${PREFIX}account`;

export function readDeviceAccount(): string | null {
  return localStore()?.getItem(DEVICE_ACCOUNT_KEY) ?? null;
}

export function writeDeviceAccount(accountId: string): void {
  try {
    localStore()?.setItem(DEVICE_ACCOUNT_KEY, accountId);
  } catch {
    // Voller oder gesperrter Speicher: Der Start fragt dann ohne Hinweis auf den Space.
  }
}

export function clearAccountStorage(accountId: string): void {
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
