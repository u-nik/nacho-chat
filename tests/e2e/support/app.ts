import { expect, type Locator, type Page, type Request, type Route, type WebSocketRoute } from "@playwright/test";
import { type Person, register } from "./keycloak.ts";
import { linkIn, mailsWithLinkTo, mailWithLinkTo } from "./mailbox.ts";
import { unique } from "./unique.ts";

const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// So beginnt der Link in der E-Mail zu einer Einladung und der, den „Link erzeugen“ anzeigt.
const INVITATION_PREFIX = `${APP_ORIGIN}/invitations/`;
// Der Start der Anwendung: Account, Spaces und die Konversationen des gezeigten Space in einem Abruf.
const BOOTSTRAP_PATH = /^\/api\/v1\/bootstrap$/;

export interface SpaceSeed {
  name: string;
  slug: string;
}

export type SpaceView = "members" | "invitations" | "settings" | "channels" | "search";

/** Ein Space, den es noch nicht gibt. */
export function newSpace(): SpaceSeed {
  const id = unique();
  return { name: `Space ${id}`, slug: `e2e-${id}` };
}

/** Das Grundgerüst der angemeldeten Person, mit stehender Echtzeit-Verbindung. */
export async function expectShell(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("account-menu")).toHaveAttribute("data-email", person.email);
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
}

/** Beantwortet die Frage nach dem Namen, die vor dem ersten Schritt in der Anwendung steht. */
export async function answerName(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("name-gate")).toBeVisible();
  await page.getByTestId("name-input").fill(person.name);
  await page.getByTestId("name-submit").click();
  await expect(page.getByTestId("name-gate")).toBeHidden();
}

/** Registriert die Person und gibt ihren Namen an. Danach steht sie auf der Startseite, noch ohne Space. */
export async function signUp(page: Page, person: Person): Promise<void> {
  await register(page, person);
  await answerName(page, person);
  await expectShell(page, person);
  await expect(page.getByTestId("start")).toBeVisible();
}

/** Öffnet über das Konto-Menü das Profil. */
export async function openProfile(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-profile").click();
  await expect(page.getByTestId("profile")).toBeVisible();
}

/** Meldet über das Konto-Menü ab. */
export async function signOut(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("signed-out")).toBeVisible();
}

/** Der Eintrag eines Space in der Space-Leiste. */
export function railItem(page: Page, slug: string): Locator {
  return page.locator(`[data-testid="space-rail-item"][data-slug="${slug}"]`);
}

/** Wartet, bis die Ansicht des Space steht: Er ist in der Leiste markiert, seine Seitenleiste trägt seinen Namen. */
export async function expectInSpace(page: Page, space: SpaceSeed): Promise<void> {
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await expect(railItem(page, space.slug)).toHaveAttribute("aria-current", "page");
}

/** Füllt den Dialog „Space anlegen“ aus, der schon offen ist, und schickt ihn ab. */
export async function submitSpace(page: Page, space: SpaceSeed): Promise<void> {
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.getByTestId("space-name-input").fill(space.name);
  await page.getByTestId("space-slug-input").fill(space.slug);
  await page.getByTestId("create-space-submit").click();
}

/** Legt über die Space-Leiste einen Space an; danach steht die Seite in ihm. */
export async function createSpace(page: Page, space: SpaceSeed = newSpace()): Promise<SpaceSeed> {
  await page.getByTestId("create-space").click();
  await submitSpace(page, space);
  await expectInSpace(page, space);
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  return space;
}

/** Die Adresse einer Ansicht eines Space; die einzige Stelle der Tests, die sie zusammensetzt. */
export function spacePath(slug: string, view: SpaceView = "members"): string {
  return `/s/${slug}/${view}`;
}

/** Die Adresse einer Konversation in einem Space; ohne Kennung passt jede. Die Anwendung baut sie selbst, der Test erkennt sie daran. */
export function conversationUrl(slug: string, conversationId = "[0-9a-f-]{36}"): RegExp {
  return new RegExp(`/s/${slug}/c/${conversationId}$`);
}

/** Wechselt über die Seitenleiste des Space in eine seiner Ansichten. */
export async function openView(page: Page, view: SpaceView): Promise<void> {
  await page.getByTestId(`nav-${view}`).click();
  await expect(page.getByTestId(view)).toBeVisible();
}

/** Die Zeile einer Person in der Mitgliederliste, gefunden über den eindeutigen Namen, unter dem sie dort steht. */
export function memberRow(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="member-row"][data-name=${JSON.stringify(person.name)}]`);
}

/** Die eigene Zeile in der Mitgliederliste. */
export function ownMemberRow(page: Page): Locator {
  return page.locator('[data-testid="member-row"][data-self="true"]');
}

/** Die Rolle im Menü einer Zeile der Mitgliederliste, das schon offen ist. */
export function roleOption(page: Page, role: "owner" | "admin" | "member"): Locator {
  return page.locator(`[data-testid="member-role-option"][data-role="${role}"]`);
}

/** Die Zeile einer offenen Einladung per E-Mail in der Liste des Space. */
export function invitationRow(page: Page, email: string): Locator {
  return page.locator(`[data-testid="invitation-row"][data-email="${email}"]`);
}

/** Die Zeile eines offenen Einladungslinks in der Liste des Space. */
export function linkRow(page: Page): Locator {
  return page.locator('[data-testid="invitation-row"][data-kind="link"]');
}

/** Lädt in der Ansicht „Einladungen“ eine Adresse ein und liefert den Link aus der E-Mail. */
export async function inviteByEmail(page: Page, email: string): Promise<string> {
  await page.getByTestId("invite-email").fill(email);
  await page.getByTestId("invite-email-submit").click();
  // Die Bestätigung nennt die Adresse, das Feld ist wieder frei, und die Einladung steht in der Liste.
  await expect(page.getByTestId("toast-invitation-sent")).toContainText(email);
  await expect(page.getByTestId("invite-email")).toHaveValue("");
  await expect(invitationRow(page, email)).toHaveAttribute("data-kind", "email");
  return linkIn(await mailWithLinkTo(email, INVITATION_PREFIX), INVITATION_PREFIX);
}

/** Die Links aus den Einladungen, die an die Adresse gingen, die jüngste zuerst; wartet, bis es `count` sind. */
export async function invitationLinksTo(email: string, count: number): Promise<string[]> {
  const mails = await mailsWithLinkTo(email, INVITATION_PREFIX, count);
  return mails.map((mail) => linkIn(mail, INVITATION_PREFIX));
}

/** Prüft, dass der Text ein Einladungslink dieser Anwendung ist. */
export function expectInvitationLink(link: string): void {
  expect(link.startsWith(INVITATION_PREFIX), `${link} beginnt nicht mit ${INVITATION_PREFIX}`).toBe(true);
}

/** Schickt das Formular „Einladungslink“ ab und liefert den Link, den die Seite danach einmal anzeigt. */
export async function submitInvitationLink(page: Page): Promise<string> {
  await page.getByTestId("invite-link-submit").click();
  await expect(page.getByTestId("created-link")).toBeVisible();
  const link = await page.getByTestId("created-link-url").inputValue();
  expectInvitationLink(link);
  return link;
}

/** Erzeugt in der Ansicht „Einladungen“ einen Einladungslink, bestätigt ihn mit „Fertig“ und liefert ihn. */
export async function createInvitationLink(page: Page): Promise<string> {
  const link = await submitInvitationLink(page);
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  return link;
}

/** Öffnet einen Einladungslink als angemeldete Person und tritt bei. */
export async function acceptInvitation(page: Page, link: string, space: SpaceSeed): Promise<void> {
  await page.goto(link);
  await expect(page.getByTestId("invitation")).toBeVisible();
  await page.getByTestId("invitation-accept").click();
  await expectInSpace(page, space);
}

/** Holt die zweite Person über einen Einladungslink in den Space, in dessen Ansicht die erste gerade steht. */
export async function addMember(owner: Page, member: Page, space: SpaceSeed): Promise<void> {
  await openView(owner, "invitations");
  const link = await createInvitationLink(owner);
  await acceptInvitation(member, link, space);
}

/**
 * Lässt die Seite ab ihrem nächsten Laden keine Events mehr hören: Die Verbindung steht, aber außer dem Gruß kommt
 * nichts an. So bleibt ihr Stand veraltet, bis sie selbst nachlädt, wie nach einem verlorenen Event.
 *
 * Nach dem Gruß lädt die Seite ihren Start einmal nach. Die Rückgabe wartet, bis das erledigt ist: Wer vorher etwas
 * am Server ändert, bekommt es mit einer dieser Antworten doch noch zu sehen.
 */
export async function muteEvents(page: Page): Promise<() => Promise<void>> {
  const asked = new Set<Request>();
  let greeted = false;
  let reloaded = false;
  page.on("request", (request) => {
    if (greeted && new URL(request.url()).pathname.startsWith("/api/")) {
      asked.add(request);
    }
  });
  const answered = (request: Request) => {
    if (asked.delete(request) && BOOTSTRAP_PATH.test(new URL(request.url()).pathname)) {
      reloaded = true;
    }
  };
  page.on("requestfinished", answered);
  page.on("requestfailed", answered);
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (typeof message === "string" && (JSON.parse(message) as { type?: string }).type === "hello") {
        asked.clear();
        greeted = true;
        reloaded = false;
        socket.send(message);
      }
    });
  });
  return async () => {
    await expect
      .poll(() => reloaded && asked.size === 0, { message: "die Seite hat nach dem Gruß nachgeladen" })
      .toBe(true);
  };
}

/**
 * Lässt der Seite ab ihrem nächsten Laden die Events der genannten Art entgehen, alle anderen kommen an: wie bei einer
 * Verbindung, die dem Subject noch nicht folgte, als dort etwas geschah.
 */
export async function loseEvents(page: Page, type: string): Promise<void> {
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (typeof message !== "string" || (JSON.parse(message) as { type?: string }).type !== type) {
        socket.send(message);
      }
    });
  });
}

/** Die Echtzeit-Verbindung einer Seite in der Hand des Tests. */
export interface EventLine {
  /** Kappt die Verbindung; neue Versuche der Seite scheitern, bis `restore` sie wieder zulässt. */
  cut: () => Promise<void>;
  restore: () => void;
}

/** Führt die Echtzeit-Verbindung der Seite ab ihrem nächsten Laden über den Test, der sie kappen und wieder zulassen kann. */
export async function controlEvents(page: Page): Promise<EventLine> {
  let online = true;
  const open = new Set<{ socket: WebSocketRoute; server: WebSocketRoute }>();
  await page.routeWebSocket(/\/ws$/, async (socket) => {
    if (!online) {
      await socket.close({ code: 1013, reason: "e2e: getrennt" });
      return;
    }
    open.add({ socket, server: socket.connectToServer() });
  });
  return {
    cut: async () => {
      online = false;
      const closing = [...open];
      open.clear();
      for (const { socket, server } of closing) {
        await server.close();
        await socket.close({ code: 1012, reason: "e2e: getrennt" });
      }
    },
    restore: () => {
      online = true;
    },
  };
}

/** Bestätigt die Rückfrage, die gerade offen ist. */
export async function confirmAlert(page: Page): Promise<void> {
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
}

/** Lehnt die Rückfrage ab, die gerade offen ist. */
export async function cancelAlert(page: Page): Promise<void> {
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
}

/** Der Toast, der den Fehler einer Aktion meldet; mit `code` der zu genau diesem Fehlercode. */
export function errorToast(page: Page, code?: string): Locator {
  return code === undefined ? page.locator('[data-testid^="toast-error-"]') : page.getByTestId(`toast-error-${code}`);
}

/** Löscht in der Ansicht „Einstellungen“ den Space; danach steht die Seite auf dem gelöschten Space. */
export async function deleteSpace(page: Page, space: SpaceSeed): Promise<void> {
  await page.getByTestId("delete-space").click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await page.getByTestId("delete-space-submit").click();
  await expect(page.getByTestId("deleted-space")).toBeVisible();
}

/**
 * Hält lesende Aufrufe an, deren Pfad passt (und für die `only` gilt), bis der Test sie freigibt: Sie erreichen den
 * Server erst dann. So zeigt er, was die Seite schon aus der Antwort auf eine Änderung weiß, ohne auf das Nachladen
 * zu warten.
 */
export async function holdReads(
  page: Page,
  path: RegExp,
  only: (url: URL) => boolean = () => true,
): Promise<() => Promise<void>> {
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  const running: Promise<void>[] = [];
  const matches = (url: URL) => path.test(url.pathname) && only(url);
  const handler = (route: Route) => {
    const answered = (async () => {
      if (route.request().method() === "GET") {
        await held;
      }
      await route.fallback();
    })();
    running.push(answered);
    return answered;
  };
  await page.route(matches, handler);
  return async () => {
    open();
    await Promise.all(running);
    await page.unroute(matches, handler);
  };
}

/** Antworten auf lesende Aufrufe, die der Server schon gegeben hat und die der Test noch zurückhält. */
export interface HeldResponses {
  /** So viele Antworten liegen vor und haben die Seite noch nicht erreicht. */
  waiting: () => number;
  release: () => Promise<void>;
}

/**
 * Hält die Antworten auf lesende Aufrufe zurück, deren Pfad passt: Der Server antwortet sofort, die Seite erfährt es
 * erst mit der Freigabe. So erreicht sie eine Antwort, die älter ist als das, was sie inzwischen selbst getan hat.
 */
export async function holdResponses(page: Page, path: RegExp): Promise<HeldResponses> {
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  let waiting = 0;
  let released = false;
  const running: Promise<void>[] = [];
  const matches = (url: URL) => path.test(url.pathname);
  const handler = (route: Route) => {
    const answered = (async () => {
      // Was nach der Freigabe beginnt, hält niemand mehr an: Es läuft nicht durch den Test, der womöglich vorher endet.
      if (released || route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      const response = await route.fetch();
      waiting += 1;
      await held;
      // Einen Aufruf, den die Seite inzwischen verworfen hat, beantwortet niemand mehr.
      await route.fulfill({ response }).catch(() => {});
    })();
    running.push(answered);
    return answered;
  };
  await page.route(matches, handler);
  return {
    waiting: () => waiting,
    release: async () => {
      released = true;
      open();
      await Promise.all(running);
      await page.unroute(matches, handler);
    },
  };
}

/** Eine Fehlerantwort der API im einheitlichen Format, für Tests, die sie dem Client vorspielen (`route.fulfill`). */
export function apiError(
  status: number,
  code: string,
  fields: { field: string; code: string }[] = [],
): { status: number; contentType: string; headers: Record<string, string>; body: string } {
  const requestId = `e2e-${code}`;
  return {
    status,
    contentType: "application/json",
    headers: { "X-Request-Id": requestId },
    body: JSON.stringify({ code, error: code, requestId, fields }),
  };
}
