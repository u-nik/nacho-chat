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

// Am Gerät gemerkte Werte je Account; Abmelden löscht sie (clearAccountStorage).
export type AccountKey = "last-space";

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
}
