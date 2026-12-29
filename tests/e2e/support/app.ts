import {
  expect,
  type Locator,
  type Page,
  type Request,
  type Response,
  type Route,
  type WebSocketRoute,
} from "@playwright/test";
import { chooseComposer, projectComposer } from "./composer.ts";
import { linkIn, mailsWithLinkTo, mailWithLinkTo } from "./mailbox.ts";
import { type Person, register } from "./sign-in.ts";
import { unique } from "./unique.ts";

const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// The link in the email for an invitation starts like this, and so does the one that "Create link" shows.
const INVITATION_PREFIX = `${APP_ORIGIN}/invitations/`;
// The start of the application: account, spaces and the conversations of the displayed space in one request.
const BOOTSTRAP_PATH = /^\/api\/v1\/bootstrap$/;
const ACCOUNT_PATH = "/api/v1/account";

export interface SpaceSeed {
  name: string;
  slug: string;
}

export type SpaceView =
  | "members"
  | "groups"
  | "emoji"
  | "invitations"
  | "integrations"
  | "workflows"
  | "roles"
  | "settings"
  | "notifications"
  | "channels"
  | "search"
  | "audit-log"
  | "imports";

/** A space that does not exist yet. */
export function newSpace(): SpaceSeed {
  const id = unique();
  return { name: `Space ${id}`, slug: `e2e-${id}` };
}

/** The shell of the signed-in person, with the real-time connection up. */
export async function expectShell(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByTestId("account-menu")).toHaveAttribute("data-email", person.email);
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
}

/**
 * The answer to the page saving the time zone of the browser, which it does by itself once a new account has a name.
 * Asked for before the step that gives it one, and awaited before the page is loaded again: otherwise the server may
 * still carry out what the old page has sent, and the new one saves the zone once more for the account from before,
 * which gets a 412.
 */
export function timeZoneSaved(page: Page): Promise<Response> {
  return page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === ACCOUNT_PATH &&
      (request.postDataJSON() as { timeZone?: string }).timeZone !== undefined
    );
  });
}

/**
 * Answers the question for the name that comes before the first step in the application. Afterwards the time zone of the
 * browser is saved as well.
 */
export async function answerName(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("name-gate")).toBeVisible();
  await page.getByTestId("name-input").fill(person.name);
  const saved = timeZoneSaved(page);
  await page.getByTestId("name-submit").click();
  await expect(page.getByTestId("name-gate")).toBeHidden();
  expect((await saved).status()).toBe(200);
}

/**
 * Registers the person and enters their name. Afterwards they are on the start page, still without a space. In a
 * project of the text field with Markdown, the account chooses it first (support/composer.ts).
 */
export async function signUp(page: Page, person: Person): Promise<void> {
  await register(page, person);
  await answerName(page, person);
  await expectShell(page, person);
  await expect(page.getByTestId("start")).toBeVisible();
  if (projectComposer() === "markdown") {
    await chooseComposer(page, "markdown");
    await page.reload();
    await expectShell(page, person);
  }
}

/** Opens the profile through the account menu. */
export async function openProfile(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("account-profile").click();
  await expect(page.getByTestId("profile")).toBeVisible();
}

/** Signs out through the account menu. */
export async function signOut(page: Page): Promise<void> {
  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("signed-out")).toBeVisible();
}

/** The entry of a space in the space rail. */
export function railItem(page: Page, slug: string): Locator {
  return page.locator(`[data-testid="space-rail-item"][data-slug="${slug}"]`);
}

/** The open dialog or drawer has its own history entry: from then on, back closes it. */
export async function expectLayerEntry(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.history.state?.layer === true)).toBe(true);
}

/** No history entry of a closed dialog or drawer is left: its step back does not race a reload or a new address. */
export async function expectLayersClosed(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.history.state?.layer === true)).toBe(false);
}

/**
 * Holds the client's own step back over the entry of a closed dialog or drawer until the test releases it, as a busy
 * browser does; `page.goBack` is not held. The release waits until the step has arrived. The client waits a second for
 * it at most, so it goes by itself shortly before.
 */
async function holdStepBack(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const back = window.history.back.bind(window.history);
    window.history.back = () => {
      const go = () => {
        window.clearTimeout(limit);
        window.removeEventListener("release-step-back", go);
        window.addEventListener("popstate", () => (document.documentElement.dataset.stepBack = "arrived"), {
          once: true,
        });
        back();
      };
      const limit = window.setTimeout(go, 700);
      window.addEventListener("release-step-back", go);
    };
  });
  return async () => {
    // The page gets a moment for what the test has just waited for.
    await page.evaluate(() => window.setTimeout(() => window.dispatchEvent(new Event("release-step-back")), 50));
    await expect(page.locator("html")).toHaveAttribute("data-step-back", "arrived");
  };
}

/**
 * Confirms the prompt for a deletion that leads to another page. The dialog's step back arrives only after the answer to
 * the deletion, or after the later one that `last` recognizes.
 */
export async function confirmBeforeStepBack(
  page: Page,
  last: (response: Response) => boolean = (response) => response.request().method() === "DELETE",
): Promise<void> {
  const release = await holdStepBack(page);
  const answered = page.waitForResponse(last);
  await confirmAlert(page);
  await answered;
  await release();
}

/** Waits until the view of the space is in place: it is marked in the rail, and its sidebar carries its name. */
export async function expectInSpace(page: Page, space: SpaceSeed): Promise<void> {
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await expect(railItem(page, space.slug)).toHaveAttribute("aria-current", "page");
}

/** Fills in the "Create a space" dialog, which is already open, and submits it. */
export async function submitSpace(page: Page, space: SpaceSeed): Promise<void> {
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.getByTestId("space-name-input").fill(space.name);
  await page.getByTestId("space-slug-input").fill(space.slug);
  await page.getByTestId("create-space-submit").click();
}

/** Creates a space through the space rail; afterwards the page is in it. */
export async function createSpace(page: Page, space: SpaceSeed = newSpace()): Promise<SpaceSeed> {
  await page.getByTestId("create-space").click();
  await submitSpace(page, space);
  await expectInSpace(page, space);
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  return space;
}

/** The URL of a view of a space; the only place in the tests that builds it. */
export function spacePath(slug: string, view: SpaceView = "members"): string {
  return `/s/${slug}/${view}`;
}

/**
 * The URL of a conversation in a space; without an ID any conversation matches. The application builds the URL itself,
 * and the test recognizes it by this.
 */
export function conversationUrl(slug: string, conversationId = "[0-9a-f-]{36}"): RegExp {
  return new RegExp(`/s/${slug}/c/${conversationId}$`);
}

// The views behind the Space's name at the top of the sidebar; the others are entries of the sidebar itself.
const MENU_VIEWS: ReadonlySet<SpaceView> = new Set([
  "members",
  "groups",
  "emoji",
  "invitations",
  "integrations",
  "workflows",
  "roles",
  "settings",
  "notifications",
]);

/** Opens the Space menu at the top of the sidebar. */
export async function openSpaceMenu(page: Page): Promise<void> {
  await page.getByTestId("space-menu").click();
  await expect(page.getByTestId("space-menu-content")).toBeVisible();
}

/** Chooses a view of the space, through the Space menu or the sidebar, without waiting for it. */
export async function chooseView(page: Page, view: SpaceView): Promise<void> {
  if (MENU_VIEWS.has(view)) {
    await openSpaceMenu(page);
  }
  await page.getByTestId(`nav-${view}`).click();
}

/** Switches to one of the views of the space through its sidebar or its Space menu. */
export async function openView(page: Page, view: SpaceView): Promise<void> {
  await chooseView(page, view);
  await expect(page.getByTestId(view)).toBeVisible();
}

/** The row of a person in the member list, found by the unique name they are listed under there. */
export function memberRow(page: Page, person: Pick<Person, "name">): Locator {
  return page.locator(`[data-testid="member-row"][data-name=${JSON.stringify(person.name)}]`);
}

/** The row of the signed-in person in the member list. */
export function ownMemberRow(page: Page): Locator {
  return page.locator('[data-testid="member-row"][data-self="true"]');
}

/** The row of a role in the list of the roles; `role` is a built-in one or the name of one of the Space. */
export function roleRow(page: Page, role: string): Locator {
  const own = `[data-testid="role-row"][data-name=${JSON.stringify(role)}]`;
  return page.locator(`[data-testid="role-row"][data-role=${JSON.stringify(role)}], ${own}`);
}

/** Opens the page of a role from the list of the roles. */
export async function openRole(page: Page, role: string): Promise<void> {
  await openView(page, "roles");
  await roleRow(page, role).getByTestId("role-link").click();
  await expect(page.getByTestId("role")).toBeVisible();
}

/** Saves what is switched on the page of a role; `takes`: somebody loses a permission, which the page asks about. */
export async function saveRole(page: Page, { takes = false } = {}): Promise<void> {
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH");
  await page.getByTestId("role-save").click();
  if (takes) {
    await confirmAlert(page);
  }
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId("role-form")).not.toHaveAttribute("data-unsaved");
}

/** Allows everybody with the role what it did not allow. */
export async function allowRole(page: Page, role: string, permission: string): Promise<void> {
  await openRole(page, role);
  await expect(page.getByTestId(`permission-${permission}`)).toHaveAttribute("aria-checked", "false");
  await page.getByTestId(`permission-${permission}`).click();
  await saveRole(page);
}

/** Takes a permission away from a role that somebody has. */
export async function takeFromRole(page: Page, role: string, permission: string): Promise<void> {
  await openRole(page, role);
  await expect(page.getByTestId(`permission-${permission}`)).toHaveAttribute("aria-checked", "true");
  await page.getByTestId(`permission-${permission}`).click();
  await saveRole(page, { takes: true });
}

/** The role in the menu of a row of the member list, which is already open: a built-in one or the ID of another. */
export function roleOption(page: Page, role: string): Locator {
  return page.locator(`[data-testid="member-role-option"][data-role="${role}"]`);
}

/** The row of a pending email invitation in the list of the space. */
export function invitationRow(page: Page, email: string): Locator {
  return page.locator(`[data-testid="invitation-row"][data-email="${email}"]`);
}

/** The row of a pending invitation link in the list of the space. */
export function linkRow(page: Page): Locator {
  return page.locator('[data-testid="invitation-row"][data-kind="link"]');
}

/** Invites an address in the "Invitations" view and returns the link from the email. */
export async function inviteByEmail(page: Page, email: string): Promise<string> {
  await page.getByTestId("invite-email").fill(email);
  await page.getByTestId("invite-email-submit").click();
  // The confirmation names the address, the field is empty again, and the invitation is in the list.
  await expect(page.getByTestId("toast-invitation-sent")).toContainText(email);
  await expect(page.getByTestId("invite-email")).toHaveValue("");
  await expect(invitationRow(page, email)).toHaveAttribute("data-kind", "email");
  return linkIn(await mailWithLinkTo(email, INVITATION_PREFIX), INVITATION_PREFIX);
}

/**
 * Invites an address as a guest into these channels in the "Invitations" view and returns the link from the email. The
 * form finds each channel through its search, by its name.
 */
export async function inviteGuestByEmail(
  page: Page,
  email: string,
  channelNames: string[],
  until?: string,
): Promise<string> {
  await page.getByTestId("invite-email").fill(email);
  await page.getByTestId("invite-role").selectOption("guest");
  if (until !== undefined) {
    // The last day as a guest, as a date field holds it (YYYY-MM-DD).
    await page.getByTestId("invite-guest-until").fill(until);
  }
  for (const name of channelNames) {
    await page.getByTestId("guest-channel-search").fill(name);
    const option = page.locator(`[data-testid="guest-channel-option"][data-name=${JSON.stringify(name)}]`);
    await option.click();
    await expect(option).toBeChecked();
  }
  await expect(page.getByTestId("guest-channels-count")).toHaveAttribute("data-count", String(channelNames.length));
  await page.getByTestId("invite-email-submit").click();
  // The confirmation names the address, the form is empty again, and the invitation is in the list as one for a guest.
  await expect(page.getByTestId("toast-invitation-sent")).toContainText(email);
  await expect(page.getByTestId("invite-email")).toHaveValue("");
  await expect(invitationRow(page, email)).toHaveAttribute("data-role", "guest");
  await expect(invitationRow(page, email)).toHaveAttribute("data-channels", String(channelNames.length));
  return linkIn(await mailWithLinkTo(email, INVITATION_PREFIX), INVITATION_PREFIX);
}

/** The links from the invitations sent to the address, the newest first; waits until there are `count` of them. */
export async function invitationLinksTo(email: string, count: number): Promise<string[]> {
  const mails = await mailsWithLinkTo(email, INVITATION_PREFIX, count);
  return mails.map((mail) => linkIn(mail, INVITATION_PREFIX));
}

/** Checks that the text is an invitation link of this application. */
export function expectInvitationLink(link: string): void {
  expect(link.startsWith(INVITATION_PREFIX), `${link} does not start with ${INVITATION_PREFIX}`).toBe(true);
}

/** Submits the "Invitation link" form and returns the link that the page then shows once. */
export async function submitInvitationLink(page: Page): Promise<string> {
  await page.getByTestId("invite-link-submit").click();
  await expect(page.getByTestId("created-link")).toBeVisible();
  const link = await page.getByTestId("created-link-url").inputValue();
  expectInvitationLink(link);
  return link;
}

/** Creates an invitation link in the "Invitations" view, confirms it with "Done" and returns it. */
export async function createInvitationLink(page: Page): Promise<string> {
  const link = await submitInvitationLink(page);
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  return link;
}

/** Opens an invitation link as a signed-in person and joins. */
export async function acceptInvitation(page: Page, link: string, space: SpaceSeed): Promise<void> {
  await page.goto(link);
  await expect(page.getByTestId("invitation")).toBeVisible();
  await page.getByTestId("invitation-accept").click();
  await expectInSpace(page, space);
}

/** Brings the second person through an invitation link into the space whose view the first person is on. */
export async function addMember(owner: Page, member: Page, space: SpaceSeed): Promise<void> {
  await openView(owner, "invitations");
  const link = await createInvitationLink(owner);
  await acceptInvitation(member, link, space);
}

/**
 * After the greeting of its connection a page reloads its start once. `greeted` says that the greeting is there; `done`
 * waits until that reload is over.
 */
function reloadAfterGreeting(page: Page): { greeted: () => void; done: () => Promise<void> } {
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
  return {
    greeted: () => {
      asked.clear();
      greeted = true;
      reloaded = false;
    },
    done: async () => {
      await expect
        .poll(() => reloaded && asked.size === 0, { message: "the page has reloaded after the greeting" })
        .toBe(true);
    },
  };
}

function isGreeting(message: string | Buffer): boolean {
  return typeof message === "string" && (JSON.parse(message) as { type?: string }).type === "hello";
}

/**
 * From its next load on, the page hears no more events: the connection is up, but nothing except the greeting arrives.
 * So its state stays outdated until it reloads by itself, as after a lost event.
 *
 * After the greeting the page reloads its start once. The returned function waits until that is done: whoever changes
 * something on the server before that still gets to see it with one of these responses.
 */
export async function muteEvents(page: Page): Promise<() => Promise<void>> {
  const reload = reloadAfterGreeting(page);
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (isGreeting(message)) {
        reload.greeted();
        socket.send(message);
      }
    });
  });
  return reload.done;
}

/**
 * From its next load on, the page misses the events of the given type, while all others arrive: as with a connection
 * that did not follow the subject yet when something happened there.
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

/** New messages that a page holds back; in the page as `window.nachoHeldMessages`. */
export interface HeldMessages {
  /** How many wait. */
  count: () => number;
  /** Passes on the next ones, all in one go. */
  letIn: (count: number) => void;
}

/**
 * From its next load on, the page holds back new messages until a script in it lets them in. Unlike a route, that
 * decides within a frame of the browser what comes before and after a message.
 *
 * The returned function waits until the page has reloaded its start after the greeting, like the one of `muteEvents`:
 * the answers to that would bring a message past the hold.
 */
export async function holdMessages(page: Page): Promise<() => Promise<void>> {
  const reload = reloadAfterGreeting(page);
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      if (socket.url().endsWith("/ws") && isGreeting(payload)) {
        reload.greeted();
      }
    });
  });
  await page.addInitScript(() => {
    const held: (() => void)[] = [];
    const messages: HeldMessages = {
      count: () => held.length,
      letIn: (count) => {
        for (const pass of held.splice(0, count)) {
          pass();
        }
      },
    };
    Object.assign(window, { nachoHeldMessages: messages });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        // Before the page's own listeners. What is passed on later comes from here and not from the connection.
        this.addEventListener("message", (event) => {
          if (event.isTrusted && (JSON.parse(event.data) as { type?: string }).type === "message.created") {
            event.stopImmediatePropagation();
            held.push(() => this.dispatchEvent(new MessageEvent("message", { data: event.data })));
          }
        });
      }
    };
  });
  return reload.done;
}

/** The real-time connection of a page in the hands of the test. */
export interface EventLine {
  /** Cuts the connection; new attempts of the page fail until `restore` allows them again. */
  cut: () => Promise<void>;
  restore: () => void;
}

/**
 * From its next load on, routes the real-time connection of the page through the test, which can cut it and allow it
 * again.
 */
export async function controlEvents(page: Page): Promise<EventLine> {
  let online = true;
  const open = new Set<{ socket: WebSocketRoute; server: WebSocketRoute; live: boolean }>();
  await page.routeWebSocket(/\/ws$/, async (socket) => {
    if (!online) {
      await socket.close({ code: 1013, reason: "e2e: disconnected" });
      return;
    }
    const line = { socket, server: socket.connectToServer(), live: true };
    // Passed on by hand in both directions: what either side sends while the line is being cut would reach a socket
    // that is already closing, which the browser reports as an error of the page.
    line.server.onMessage((message) => {
      if (line.live) {
        socket.send(message);
      }
    });
    socket.onMessage((message) => {
      if (line.live) {
        line.server.send(message);
      }
    });
    open.add(line);
  });
  return {
    cut: async () => {
      online = false;
      const closing = [...open];
      open.clear();
      for (const line of closing) {
        line.live = false;
        await line.server.close();
        await line.socket.close({ code: 1012, reason: "e2e: disconnected" });
      }
    },
    restore: () => {
      online = true;
    },
  };
}

/** Confirms the confirmation prompt that is open right now. */
export async function confirmAlert(page: Page): Promise<void> {
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
}

/** Declines the confirmation prompt that is open right now. */
export async function cancelAlert(page: Page): Promise<void> {
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
}

/**
 * Chooses an entry of a menu within a menu. The pointer crosses over at the height of the entry that opened the submenu
 * and only then moves down in it: on a slanted way it passes other entries of the menu, and one that rests on them for
 * long enough closes the submenu.
 */
export async function chooseInSubmenu(page: Page, entry: Locator): Promise<void> {
  const opener = page.locator('[role="menuitem"][aria-haspopup="menu"][data-state="open"]');
  const [from, to] = [await opener.boundingBox(), await entry.boundingBox()];
  if (from === null || to === null) {
    throw new Error("the entry of the submenu is not shown");
  }
  await page.mouse.move(to.x + to.width / 2, from.y + from.height / 2, { steps: 10 });
  await entry.click();
}

/** The toast that reports the error of an action; with `code`, the one for exactly this error code. */
export function errorToast(page: Page, code?: string): Locator {
  return code === undefined ? page.locator('[data-testid^="toast-error-"]') : page.getByTestId(`toast-error-${code}`);
}

/** Deletes the space in the "Settings" view; afterwards the page shows the deleted space. */
export async function deleteSpace(page: Page, space: SpaceSeed): Promise<void> {
  await page.getByTestId("delete-space").click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await page.getByTestId("delete-space-submit").click();
  await expect(page.getByTestId("deleted-space")).toBeVisible();
}

/**
 * Holds back read requests whose path matches (and for which `only` holds) until the test releases them: only then do
 * they reach the server. That way the test shows what the page already knows from the response to a change, without
 * waiting for the reload.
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

/** Responses to read requests that the server has already given and that the test still holds back. */
export interface HeldResponses {
  /** This many responses are there and have not reached the page yet. */
  waiting: () => number;
  release: () => Promise<void>;
}

/**
 * Holds back the responses to read requests whose path matches: the server responds immediately, the page learns about
 * it only on release. That way a response reaches the page that is older than what the page has done itself in the
 * meantime.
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
      // Nothing that starts after the release is held back any more: it does not go through the test, which may end
      // before.
      if (released || route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      const response = await route.fetch();
      waiting += 1;
      await held;
      // A request that the page has dropped in the meantime is no longer answered.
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

/** Counts how often the page reads what is under this path from now on. */
export function countReads(page: Page, path: RegExp): () => number {
  let reads = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && path.test(new URL(request.url()).pathname)) {
      reads += 1;
    }
  });
  return () => reads;
}

/**
 * Follows what the page reads under this path from now on. The returned function waits until the page has asked at least
 * `count` times and no request is on its way any more: what somebody may no longer read after that, no late one asks for.
 */
export function followReads(page: Page, path: RegExp): (count: number) => Promise<void> {
  const open = new Set<Request>();
  let asked = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && path.test(new URL(request.url()).pathname)) {
      asked += 1;
      open.add(request);
    }
  });
  page.on("requestfinished", (request) => open.delete(request));
  page.on("requestfailed", (request) => open.delete(request));
  return async (count) => {
    await expect
      .poll(() => asked >= count && open.size === 0, { message: `the page has read ${path} ${count} times` })
      .toBe(true);
  };
}

/** An error response of the API in the uniform format, for tests that play it to the client (`route.fulfill`). */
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
