// What the page and the desktop app (apps/desktop) say to each other, without the browser (docs/specification.md 5.12).
// The app shows the installation in a web view of its own and puts `nachoDesktop` on the window before the page's
// scripts run (apps/desktop/src-tauri/src/bridge.js). It adds only what a tab cannot do: the number on the app's
// icon, notifications while its window is closed, the menu. The page talks to it only through src/lib/desktop.ts.

// The commands of the app's menu that the page carries out: they open the overlays of the keyboard shortcuts of the same
// name (src/constants/hotkeys.ts).
export const DESKTOP_COMMANDS = ["switcher", "shortcuts"] as const;
export type DesktopCommand = (typeof DESKTOP_COMMANDS)[number];

// What the app asks of the page: open the message of a notification the person clicked, or carry out a command of
// the menu.
export type DesktopRequest =
  | { type: "open"; spaceId: string; conversationId: string; messageId: string }
  | { type: "command"; command: DesktopCommand };

// A notification the app shows, with the message that a click on it opens.
export interface DesktopNotice {
  title: string;
  body: string;
  spaceId: string;
  conversationId: string;
  messageId: string;
}

// The object the app puts on the window. `notify` resolves to whether the app showed the notification: not while the
// person sits in front of its window. `listen` returns the way to stop listening.
export interface DesktopShell {
  version: 1;
  setBadge: (count: number) => Promise<void>;
  notify: (notice: DesktopNotice) => Promise<boolean>;
  listen: (listener: (request: unknown) => void) => () => void;
}

export function isDesktopShell(value: unknown): value is DesktopShell {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const shell = value as Record<string, unknown>;
  return (
    shell.version === 1 &&
    typeof shell.setBadge === "function" &&
    typeof shell.notify === "function" &&
    typeof shell.listen === "function"
  );
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

function isCommand(value: unknown): value is DesktopCommand {
  return typeof value === "string" && (DESKTOP_COMMANDS as readonly string[]).includes(value);
}

// Nobody has checked what arrives from the app: only a request of a known shape counts.
export function parseDesktopRequest(data: unknown): DesktopRequest | null {
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const request = data as Record<string, unknown>;
  if (request.type === "open") {
    const { spaceId, conversationId, messageId } = request;
    if (isId(spaceId) && isId(conversationId) && isId(messageId)) {
      return { type: "open", spaceId, conversationId, messageId };
    }
    return null;
  }
  if (request.type === "command" && isCommand(request.command)) {
    return { type: "command", command: request.command };
  }
  return null;
}

// The scheme under which the desktop app opens links (`nacho://<host>/<path>` stands for `https://<host>/<path>`).
export const APP_SCHEME = "nacho";

// What the app sends along with its sign-in (docs/specification.md 5.3): the challenge of PKCE (S256, RFC 7636: the
// hash of its verifier as 43 characters of base64url) and its state (at least 128 random bits as URL-safe text). The same
// rules as in apps/server/internal/auth/apps.go.
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{22,128}$/;
// The server's code: URL-safe text. Its length is the server's business, which checks the code when the app redeems it.
const CODE = /^[A-Za-z0-9_-]{16,256}$/;

// Whether the confirmation page holds a sign-in that the app can have started.
export function isAppSignIn(challenge: string, state: string): boolean {
  return CHALLENGE.test(challenge) && STATE.test(state);
}

// The link that hands the app the code that the person confirmed in the browser: the address of the exchange without
// the verifier, which only the app knows. null for what the server cannot have issued.
export function appSignInLink(host: string, code: string, state: string): string | null {
  if (host === "" || !CODE.test(code) || !STATE.test(state)) {
    return null;
  }
  return `${APP_SCHEME}://${host}/auth/app/session?${new URLSearchParams({ code, state })}`;
}
