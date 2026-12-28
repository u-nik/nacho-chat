import type { Page } from "@playwright/test";
import { accessibilityProblems } from "./support/accessibility.ts";
import {
  addMember,
  allowRole,
  confirmAlert,
  confirmBeforeStepBack,
  createSpace,
  errorToast,
  expectLayerEntry,
  memberRow,
  muteEvents,
  openRole,
  openSpaceMenu,
  openView,
  roleOption,
  roleRow,
  saveRole,
  signUp,
  spacePath,
  takeFromRole,
} from "./support/app.ts";
import {
  call,
  mainChannel,
  messageAt,
  openMessageMenu,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, type Person } from "./support/sign-in.ts";

// The roles of a Space (docs/specification.md 3.3): owners make them and give them, and what they allow applies at once.

const ROLE_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/roles$/;
const ROLE_PATH = /^\/api\/v1\/spaces\/[^/]+\/roles\/[^/]+$/;
const MEMBER_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
const SPACE_PATH = /^\/api\/v1\/spaces\/[^/]+$/;
const MESSAGE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+$/;

interface Role {
  id: string;
  etag: string;
  name: string;
}

/** Makes a role of the Space as the person of the page, without its editor. */
function createRole(page: Page, spaceId: string, name: string, permissions: string[]): Promise<Role> {
  return call<Role>(page, "POST", `/api/v1/spaces/${spaceId}/roles`, { name, permissions });
}

/** Gives a role of the Space to a member as the person of the page, without the member list. */
async function giveRole(page: Page, spaceId: string, memberId: string, role: Role): Promise<void> {
  await call(page, "PATCH", `/api/v1/spaces/${spaceId}/members/${memberId}`, { roleId: role.id });
}

/** Chooses a role in the menu of a row of the member list. */
async function chooseRole(page: Page, person: Person, name: string): Promise<void> {
  await memberRow(page, person).getByTestId("member-menu").click();
  await page.getByTestId("member-role-option").filter({ hasText: name }).click();
}

/** Whether the menu on a message offers to delete it; leaves the menu closed. */
async function offersToDelete(page: Page, seq: number): Promise<boolean> {
  await openMessageMenu(page, messageAt(page, seq));
  const offered = await page.getByTestId("message-delete").isVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-menu-content")).toBeHidden();
  return offered;
}

/** Holds back requests with this method to these paths until the returned function lets them go. */
async function holdBack(page: Page, method: string, path: RegExp): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => path.test(url.pathname),
    async (route) => {
      if (route.request().method() === method) {
        await released;
      }
      await route.fallback();
    },
  );
  return release;
}

/** Whether the page fits into the width of the window. */
function fitsTheWidth(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}

test("an owner makes a role and gives it; what it allows comes and goes without a reload", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, ["Werbung", "Noch mehr Werbung"]);
  await expect(messageAt(bensPage, 2)).toBeVisible();
  expect(await offersToDelete(bensPage, 1)).toBe(false);

  // A new role begins as a copy of what members may; Anna adds that it deletes what others wrote.
  await openView(page, "roles");
  await expect(page.getByTestId("roles-empty")).toBeVisible();
  await page.getByTestId("role-new").click();
  await expect(page.getByTestId("role-from")).toHaveValue("member");
  await expect(page.getByTestId("permission-channels.create")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("permission-messages.moderate")).toHaveAttribute("aria-checked", "false");
  await page.getByTestId("role-name-input").fill("Moderator");
  await page.getByTestId("role-description-input").fill("Hält die Channels frei von Werbung");
  await page.getByTestId("permission-messages.moderate").click();
  await page.getByTestId("create-role-submit").click();
  await expect(page.getByTestId("toast-role-created")).toBeVisible();
  await expect(page.getByTestId("role-people")).toHaveAttribute("data-members", "0");

  // The page leads to the member list, whose menu offers the role next to the built-in ones; the badge shows its name.
  await openView(page, "members");
  await chooseRole(page, ben, "Moderator");
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveText("Moderator");
  await openView(page, "roles");
  await expect(roleRow(page, "Moderator")).toHaveAttribute("data-members", "1");

  // Ben has not reloaded: he reads what his role is called and deletes Anna's message; invitations stay closed to him.
  await expect(bensPage.getByTestId("own-role")).toHaveText("Moderator");
  await expect.poll(() => offersToDelete(bensPage, 1)).toBe(true);
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-delete").click();
  await confirmAlert(bensPage);
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-deleted", "true");
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-invitations")).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-roles")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  // Anna takes the permission away, and the page tells her how many people it affects. Ben's page is still open.
  await openRole(page, "Moderator");
  await page.getByTestId("permission-messages.moderate").click();
  await page.getByTestId("role-save").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("1 Person");
  await expect(page.getByTestId("alert-dialog")).toContainText("Nachrichten anderer löschen");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-role-saved")).toBeVisible();
  await expect.poll(() => offersToDelete(bensPage, 2)).toBe(false);
});

test("a right that is gone before the page has heard of it is explained", async ({ page, newSession, guard }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await postMessages(page, main, ["Werbung"]);
  await giveRole(page, main.spaceId, bensId, await createRole(page, main.spaceId, "Moderator", ["messages.moderate"]));
  // Ben's page hears no events: it learns that the permission is gone only from his own attempt.
  await muteEvents(bensPage);
  await bensPage.reload();
  await expect(messageAt(bensPage, 1)).toBeVisible();
  await takeFromRole(page, "Moderator", "messages.moderate");

  guard.allowStatus(403, MESSAGE_PATH);
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-delete").click();
  await confirmAlert(bensPage);
  await expect(errorToast(bensPage, "forbidden")).toBeVisible();
  await expect(messageAt(bensPage, 1)).not.toHaveAttribute("data-deleted", "true");
  await expect.poll(() => offersToDelete(bensPage, 1)).toBe(false);
});

test("a deleted role leaves its people as plain members", async ({ page, newSession }) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const role = await createRole(page, main.spaceId, "Redaktion", ["members.invite", "channels.create"]);
  await giveRole(page, main.spaceId, await ownMemberId(bensPage, space), role);
  await openView(page, "members");
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveText("Redaktion");
  await openView(bensPage, "invitations");
  await expect(bensPage.getByTestId("invite-email")).toBeVisible();

  await openRole(page, "Redaktion");
  await page.getByTestId("role-delete").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("1 Person");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-role-deleted")).toBeVisible();
  await expect(page.getByTestId("roles-empty")).toBeVisible();
  await expect(roleRow(page, "member")).toHaveAttribute("data-members", "1");
  await openView(page, "members");
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("own-role")).toHaveText("Mitglied");
  // The page Ben has open closes for him.
  await expect(bensPage.getByTestId("invitations").getByTestId("no-access")).toBeVisible();
});

test("a deleted role leads to the list even if the browser is late with the step back from the question", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const role = await createRole(page, (await mainChannel(page, space)).spaceId, "Redaktion", []);
  await openRole(page, "Redaktion");
  // Whether the page has said that the role no longer exists.
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="role-gone"]') !== null) {
        document.documentElement.dataset.roleGone = "shown";
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByTestId("role-delete").click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  // By then the page also knows the roles without this one.
  await confirmBeforeStepBack(page, (response) => ROLE_LIST_PATH.test(new URL(response.url()).pathname));
  await expect(page).toHaveURL(new RegExp(`${spacePath(space.slug, "roles")}$`));
  await expect(page.getByTestId("toast-role-deleted")).toBeVisible();
  await expect(page.getByTestId("roles-empty")).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-role-gone", "shown");

  // Going back closes what is in front first; afterwards it leads to the page before, once.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("quick-switcher")).toBeVisible();
  await expectLayerEntry(page);
  await page.goBack();
  await expect(page.getByTestId("quick-switcher")).toHaveCount(0);
  await expect(page.getByTestId("roles-empty")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${spacePath(space.slug, "roles")}/${role.id}$`));
  await expect(page.getByTestId("role-gone")).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("roles-empty")).toBeVisible();
});

test("whoever looks after the Space sees its roles locked and gives only what their own allows", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const cleo = newPerson();
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);
  // Beyond what members may, the role manages the Space and its members, but no integrations.
  const manager = await createRole(page, main.spaceId, "Verwaltung", [
    "space.manage",
    "members.manage",
    "channels.create",
    "channels.mention_all",
    "emoji.add",
  ]);
  const support = await createRole(page, main.spaceId, "Support", ["channels.create"]);
  const technology = await createRole(page, main.spaceId, "Technik", ["integrations.manage"]);
  await giveRole(page, main.spaceId, await ownMemberId(bensPage, space), manager);

  await openView(bensPage, "roles");
  await expect(bensPage.getByTestId("roles-read-only")).toBeVisible();
  await expect(bensPage.getByTestId("role-new")).toHaveCount(0);
  await openRole(bensPage, "Verwaltung");
  await expect(bensPage.getByTestId("role-read-only")).toBeVisible();
  await expect(bensPage.getByTestId("role-name-input")).toBeDisabled();
  await expect(bensPage.getByTestId("permission-space.manage")).toBeDisabled();
  await expect(bensPage.getByTestId("role-save")).toHaveCount(0);
  await expect(bensPage.getByTestId("role-delete")).toHaveCount(0);
  await expect(bensPage.getByTestId("role-duplicate")).toHaveCount(0);
  await bensPage.goto(`${spacePath(space.slug, "roles")}/new`);
  await expect(bensPage.getByTestId("no-access")).toBeVisible();

  // Of what members may he switches what he has himself.
  await openRole(bensPage, "member");
  await expect(bensPage.getByTestId("permission-emoji.add")).toBeEnabled();
  await expect(bensPage.getByTestId("permission-integrations.manage")).toBeDisabled();
  await expect(bensPage.getByTestId("permission-integrations.manage-lock")).toHaveAttribute("data-lock", "beyond");
  await bensPage.getByTestId("permission-emoji.add").click();
  await saveRole(bensPage, { takes: true });

  // He gives roles that allow no more than his own; the others say why not. Anna's row offers him nothing.
  await openView(bensPage, "members");
  await expect(memberRow(bensPage, cleo)).toBeVisible();
  await expect(memberRow(bensPage, anna)).toBeVisible();
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
  await memberRow(bensPage, cleo).getByTestId("member-menu").click();
  await expect(roleOption(bensPage, support.id)).toBeEnabled();
  await expect(roleOption(bensPage, "owner")).toHaveAttribute("data-lock", "owners");
  await expect(roleOption(bensPage, "guest")).toHaveAttribute("data-lock", "guests");
  await expect(roleOption(bensPage, "admin")).toHaveAttribute("data-lock", "beyond");
  await expect(roleOption(bensPage, technology.id)).toHaveAttribute("data-lock", "beyond");
  await expect(roleOption(bensPage, technology.id)).toContainText("Erlaubt mehr als deine eigene Rolle.");
  await roleOption(bensPage, support.id).click();
  await expect(memberRow(bensPage, cleo).getByTestId("member-role")).toHaveText("Support");

  // The filter narrows the list to one role and is part of the address.
  await bensPage.getByTestId("member-filter").selectOption({ label: "Support" });
  await expect(bensPage.getByTestId("member-list")).toHaveAttribute("data-filter", support.id);
  await expect(bensPage.getByTestId("member-row")).toHaveCount(1);
  await expect(memberRow(bensPage, cleo)).toBeVisible();
  await bensPage.reload();
  await expect(bensPage.getByTestId("member-filter")).toHaveValue(support.id);
  await expect(memberRow(bensPage, cleo)).toBeVisible();
  await expect(memberRow(bensPage, ben)).toHaveCount(0);
});

test("what is changed while the page asks whom it affects is saved as well, and nobody deletes meanwhile", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const role = await createRole(page, main.spaceId, "Moderator", ["messages.moderate", "channels.create"]);
  await giveRole(page, main.spaceId, await ownMemberId(bensPage, space), role);
  await openRole(page, "Moderator");
  const answer = await holdBack(page, "GET", ROLE_LIST_PATH);
  await page.getByTestId("permission-messages.moderate").click();
  await page.getByTestId("role-save").click();
  await page.getByTestId("permission-channels.create").click();
  await page.getByTestId("role-description-input").fill("Passt auf");
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  answer();
  await expect(page.getByTestId("alert-dialog")).toContainText("Channels anlegen und Nachrichten anderer löschen");

  const save = await holdBack(page, "PATCH", ROLE_PATH);
  await confirmAlert(page);
  await expect(page.getByTestId("role-delete")).toBeDisabled();
  save();
  await expect(page.getByTestId("toast-role-saved")).toBeVisible();
  await expect(page.getByTestId("role-delete")).toBeEnabled();
  await page.reload();
  await expect(page.getByTestId("role-description-input")).toHaveValue("Passt auf");
  await expect(page.getByTestId("permission-channels.create")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("permission-messages.moderate")).toHaveAttribute("aria-checked", "false");

  // The other way round, nobody saves a role that is being deleted; the button does not claim to be saving.
  await page.getByTestId("role-description-input").fill("Passt nicht mehr auf");
  await expect(page.getByTestId("role-save")).toBeEnabled();
  const remove = await holdBack(page, "DELETE", ROLE_PATH);
  await page.getByTestId("role-delete").click();
  await confirmAlert(page);
  await expect(page.getByTestId("role-save")).toBeDisabled();
  await expect(page.getByTestId("role-save")).toHaveText("Speichern");
  await expect(page.getByTestId("role-description-input")).toBeDisabled();
  remove();
  await expect(page.getByTestId("toast-role-deleted")).toBeVisible();
});

test("what is switched on the page of Member while it asks whom it affects is saved as well", async ({
  page,
  newSession,
}) => {
  await spaceWithTwo(page, newSession);
  await openRole(page, "member");
  const answer = await holdBack(page, "GET", ROLE_LIST_PATH);
  await page.getByTestId("permission-channels.create").click();
  await page.getByTestId("role-save").click();
  await page.getByTestId("permission-emoji.add").click();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  answer();
  await expect(page.getByTestId("alert-dialog")).toContainText("Channels anlegen und Emoji hinzufügen");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-role-saved")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("permission-channels.create")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("permission-emoji.add")).toHaveAttribute("aria-checked", "false");
});

test("whoever is no owner any more while the page asks saves nothing, and focus stays on the page", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const members = `/api/v1/spaces/${main.spaceId}/members`;
  const role = await createRole(page, main.spaceId, "Support", ["channels.create"]);
  await call(page, "PATCH", `${members}/${await ownMemberId(bensPage, space)}`, { role: "owner" });
  const cleo = newPerson();
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);
  await giveRole(page, main.spaceId, await ownMemberId(cleosPage, space), role);
  await openRole(page, "Support");
  await page.getByTestId("permission-channels.create").click();
  await page.getByTestId("role-save").click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();

  const saved: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saved.push(request.url());
    }
  });
  await call(bensPage, "PATCH", `${members}/${await ownMemberId(page, space)}`, { role: "admin" });
  await expect(page.getByTestId("role-read-only")).toBeAttached();
  await confirmAlert(page);
  await expect(page.getByTestId("role-people-link")).toBeFocused();
  await expect(page.getByTestId("permission-channels.create")).toHaveAttribute("aria-checked", "true");
  expect(saved).toEqual([]);
});

test("nobody asks for the roles of a Space that somebody else has just deleted", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await call(page, "PATCH", `/api/v1/spaces/${main.spaceId}/members/${await ownMemberId(bensPage, space)}`, {
    role: "owner",
  });
  await openRole(page, "member");
  await expect(page.getByTestId("role-form")).toBeVisible();
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (ROLE_LIST_PATH.test(path) || SPACE_PATH.test(path)) {
      asked.push(path);
    }
  });
  await call(bensPage, "PUT", `/api/v1/spaces/${main.spaceId}/deletion`, { slug: space.slug });
  await expect(page.getByTestId("deleted-space-purge")).toBeVisible();
  expect(asked).toEqual([]);
});

test("whoever is no owner any more while they change a role sees it as it is saved", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const members = `/api/v1/spaces/${main.spaceId}/members`;
  await call(page, "PATCH", `${members}/${await ownMemberId(bensPage, space)}`, { role: "owner" });
  await createRole(page, main.spaceId, "Support", ["channels.create"]);
  await openRole(page, "Support");
  await page.getByTestId("role-name-input").fill("Kundendienst");
  await page.getByTestId("permission-emoji.add").click();
  await expect(page.getByTestId("role-unsaved")).toBeVisible();

  await call(bensPage, "PATCH", `${members}/${await ownMemberId(page, space)}`, { role: "admin" });
  await expect(page.getByTestId("role-read-only")).toBeVisible();
  await expect(page.getByTestId("role-name-input")).toHaveValue("Support");
  await expect(page.getByTestId("role-name-input")).toBeDisabled();
  await expect(page.getByTestId("permission-emoji.add")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("role-save")).toHaveCount(0);
  // Nothing is left to be lost: leaving asks nothing.
  await openView(page, "members");
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("the page of Member follows what somebody else changes, and a switch that locks can still be put back", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const kept = ["space.manage", "channels.create"];
  const role = await createRole(page, main.spaceId, "Verwaltung", [...kept, "groups.create", "emoji.add"]);
  await giveRole(page, main.spaceId, await ownMemberId(bensPage, space), role);
  await openRole(bensPage, "member");
  await expect(bensPage.getByTestId("permission-members.invite")).toHaveAttribute("aria-checked", "false");
  await allowRole(page, "member", "members.invite");
  await expect(bensPage.getByTestId("permission-members.invite")).toHaveAttribute("aria-checked", "true");

  // Ben switches something off that he may not do himself by the time he would save it.
  await bensPage.getByTestId("permission-emoji.add").click();
  await expect(bensPage.getByTestId("role-unsaved")).toBeVisible();
  await call(page, "PATCH", `/api/v1/spaces/${main.spaceId}/roles/${role.id}`, { permissions: kept }, role.etag);
  await expect(bensPage.getByTestId("permission-groups.create")).toBeDisabled();
  await expect(bensPage.getByTestId("permission-emoji.add")).toBeEnabled();
  await bensPage.getByTestId("permission-emoji.add").click();
  await expect(bensPage.getByTestId("permission-emoji.add")).toHaveAttribute("aria-checked", "true");
  await expect(bensPage.getByTestId("permission-emoji.add")).toBeDisabled();
  await expect(bensPage.getByTestId("role-unsaved")).toHaveCount(0);
});

test("another role to begin with keeps what was changed, and stays chosen when it is deleted", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const support = await createRole(page, main.spaceId, "Support", ["members.invite"]);
  await openView(page, "roles");
  await page.getByTestId("role-new").click();
  await page.getByTestId("permission-messages.moderate").click();
  await page.getByTestId("role-from").selectOption({ label: "Support" });
  await expect(page.getByTestId("permission-members.invite")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("permission-channels.create")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("permission-messages.moderate")).toHaveAttribute("aria-checked", "true");

  // The client can ask twice and drop the first request, whose answer then has no body to read.
  const reloaded = page.waitForResponse(async (response) => {
    if (!ROLE_LIST_PATH.test(new URL(response.url()).pathname)) {
      return false;
    }
    const list = (await response.json().catch(() => null)) as { items: Role[] } | null;
    return list?.items.length === 0;
  });
  await call(page, "DELETE", `/api/v1/spaces/${main.spaceId}/roles/${support.id}`, undefined, support.etag);
  await reloaded;
  await expect(page.getByTestId("role-from")).toHaveValue(support.id);
  await expect(page.getByTestId("permission-members.invite")).toHaveAttribute("aria-checked", "true");
});

test("narrowed to Member, the list shows the people the role counts", async ({ page, newSession }) => {
  const { ben, space, main } = await spaceWithTwo(page, newSession);
  const cleo = newPerson();
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);
  const mia = newPerson();
  const miasPage = await newSession();
  await signUp(miasPage, mia);
  await addMember(page, miasPage, space);
  const support = await createRole(page, main.spaceId, "Support", []);
  await giveRole(page, main.spaceId, await ownMemberId(miasPage, space), support);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/bots`, { name: "Helfer" });
  // In a large Space, a page of the server can hold nobody to show: here the first one is empty, and between Ben's and
  // Cleo's stands one with Mia and the bot. To the server, Mia is a `member` with a role of the Space; the bot is there
  // because a pod of the previous release, which does not know `bots`, names it.
  const pages = [[], [ben.name], [mia.name, "Helfer"], [cleo.name]];
  const named: string[] = [];
  await page.route(
    (url) => MEMBER_LIST_PATH.test(url.pathname) && url.searchParams.get("role") === "member",
    async (route) => {
      const url = new URL(route.request().url());
      const index = Number(url.searchParams.get("cursor") ?? 0);
      url.searchParams.delete("cursor");
      url.searchParams.delete("bots");
      const response = await route.fetch({ url: url.href });
      const { items } = (await response.json()) as { items: { name: string }[] };
      const nextCursor = index + 1 < pages.length ? String(index + 1) : null;
      const shown = items.filter((item) => pages[index]?.includes(item.name));
      named.push(...shown.map((item) => item.name));
      await route.fulfill({ json: { items: shown, nextCursor } });
    },
  );
  await openRole(page, "member");
  await expect(page.getByTestId("role-people")).toHaveAttribute("data-members", "2");
  await page.getByTestId("role-people-link").click();
  await expect(page.getByTestId("member-list")).toHaveAttribute("data-filter", "member");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await expect(memberRow(page, ben)).toBeVisible();
  await page.getByTestId("members-more").click();
  await expect(memberRow(page, cleo)).toBeVisible();
  await expect(page.getByTestId("member-row")).toHaveCount(2);
  await expect(page.getByTestId("members-more")).toHaveCount(0);
  expect(named, "the answers name whom the list leaves out").toEqual(expect.arrayContaining([mia.name, "Helfer"]));
  // With everybody shown the owner and Mia are there as well, and the bot still is not.
  await page.getByTestId("member-filter").selectOption("");
  await expect(page.getByTestId("member-list")).toHaveAttribute("data-filter", "all");
  await expect(page.getByTestId("member-row")).toHaveCount(4);
  await expect(memberRow(page, mia)).toBeVisible();
  await expect(memberRow(page, { name: "Helfer" })).toHaveCount(0);
});

test("a name that is taken or that of a built-in role shows at the field, and the input stays", async ({
  page,
  newSession,
  guard,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await createRole(page, main.spaceId, "Support", []);
  await openView(page, "roles");
  await page.getByTestId("role-new").click();
  await page.getByTestId("role-name-input").fill("admin");
  // As long as nobody saves, the field shows no warning.
  await expect(page.getByTestId("role-name-input-error")).toHaveCount(0);
  guard.allowStatus(400, ROLE_LIST_PATH);
  await page.getByTestId("create-role-submit").click();
  await expect(page.getByTestId("role-name-input-error")).toHaveAttribute("data-code", "reserved");

  guard.allowStatus(409, ROLE_LIST_PATH);
  await page.getByTestId("role-name-input").fill("SUPPORT");
  await page.getByTestId("permission-groups.create").click();
  await page.getByTestId("create-role-submit").click();
  await expect(page.getByTestId("role-name-input-error")).toHaveAttribute("data-code", "taken");
  await expect(page.getByTestId("permission-groups.create")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("role-name-input").fill("Zweiter Support");
  await page.getByTestId("create-role-submit").click();
  await expect(page.getByTestId("role-name-input")).toHaveValue("Zweiter Support");
  await expect(page.getByTestId("role-form")).toBeVisible();

  // A copy starts with what the other role allows.
  await page.getByTestId("role-duplicate").click();
  await expect(page.getByTestId("create-role-form")).toBeVisible();
  await expect(page.getByTestId("permission-groups.create")).toHaveAttribute("aria-checked", "true");
});

test("two tabs: a role changed in the first shows as a conflict in the second", async ({
  context,
  page,
  newSession,
  guard,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await createRole(page, main.spaceId, "Support", ["channels.create"]);
  await openRole(page, "Support");
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("role-form")).toBeVisible();
  await page.getByTestId("role-name-input").fill("Kundendienst");
  await saveRole(page);

  guard.allowStatus(412, ROLE_PATH);
  await secondTab.getByTestId("permission-emoji.add").click();
  await secondTab.getByTestId("role-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("role-save")).toBeDisabled();
  // "Apply my changes" puts them on top of the newer version: the name from the first tab stays.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("role-name-input")).toHaveValue("Kundendienst");
  await saveRole(secondTab);
  await expect(page.getByTestId("permission-emoji.add")).toHaveAttribute("aria-checked", "true");
});

test("roles work with the keyboard alone", async ({ page, newSession }) => {
  const { ben } = await spaceWithTwo(page, newSession);
  await openView(page, "roles");
  await page.getByTestId("role-new").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("create-role-form")).toBeVisible();
  await page.getByTestId("role-name-input").focus();
  await page.keyboard.type("Moderator");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("role-description-input")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("role-from")).toBeFocused();
  await page.keyboard.press("Tab");
  // The switches follow in the order in which they are read.
  await expect(page.getByTestId("permission-space.manage")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("permission-space.manage")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("permission-space.manage")).toHaveAccessibleName("Space verwalten");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("permission-members.manage")).toBeFocused();
  // What the permission opens up is read out with it.
  await expect(page.getByTestId("permission-members.manage")).toHaveAccessibleDescription(
    /Wer das darf, kann alle übrigen Rechte der eigenen Rolle weitergeben\./,
  );
  await page.getByTestId("create-role-submit").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("toast-role-created")).toBeVisible();

  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("member-menu-content")).toBeVisible();
  await page.keyboard.type("Mod");
  await expect(page.getByTestId("member-role-option").filter({ hasText: "Moderator" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveText("Moderator");
});

test("the pages of the roles are accessible, light and dark, wide and narrow", async ({ page, newSession }) => {
  test.slow();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const role = await createRole(page, main.spaceId, "Moderator", ["messages.moderate", "members.manage"]);
  await giveRole(page, main.spaceId, await ownMemberId(bensPage, space), role);
  await allowRole(page, "member", "members.invite");
  // Without motion, no color is measured on its way from one scheme to the other.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const roles = spacePath(space.slug, "roles");
  const pages = [
    { path: roles, ready: "own-role-list" },
    { path: `${roles}/new`, ready: "create-role-form" },
    { path: `${roles}/${role.id}`, ready: "role-form" },
    { path: `${roles}/member`, ready: "role-form" },
    { path: `${roles}/admin`, ready: "role-fixed" },
    { path: `${spacePath(space.slug, "members")}?role=${role.id}`, ready: "member-list" },
  ];
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 360, height: 740 },
  ]) {
    await page.setViewportSize(viewport);
    for (const { path, ready } of pages) {
      await page.goto(path);
      await expect(page.getByTestId(ready)).toBeVisible();
      expect(await fitsTheWidth(page), `${path} at ${viewport.width}`).toBe(true);
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        // Asked until the page is at rest: a button that has just become usable is still gaining its color.
        await expect
          .poll(() => accessibilityProblems(page), { message: `${path} at ${viewport.width}, ${colorScheme}` })
          .toEqual([]);
      }
    }
  }
  // The dialog before somebody loses a permission.
  await page.goto(`${roles}/${role.id}`);
  await page.getByTestId("permission-messages.moderate").click();
  await page.getByTestId("role-save").click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await expect.poll(() => accessibilityProblems(page, '[data-testid="alert-dialog"]')).toEqual([]);
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("role-unsaved")).toBeVisible();
});
