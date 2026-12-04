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
