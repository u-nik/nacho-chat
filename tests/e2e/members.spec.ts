import type { Page } from "@playwright/test";
import {
  addMember,
  apiError,
  cancelAlert,
  confirmAlert,
  createInvitationLink,
  createSpace,
  delayStepsBack,
  errorToast,
  expectInSpace,
  expectLayersClosed,
  expectStepBack,
  holdReads,
  invitationRow,
  inviteByEmail,
  linkRow,
  memberRow,
  muteEvents,
  openSpaceMenu,
  openView,
  ownMemberRow,
  railItem,
  roleOption,
  signUp,
  type SpaceSeed,
} from "./support/app.ts";
import { addToChannel, call, createChannel, mainChannel, openConversation, ownMemberId } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, type Person } from "./support/sign-in.ts";
import { linkIn, mailWithLinkTo } from "./support/mailbox.ts";

// The calls on a single member, the member list of a Space, and the list of the Spaces.
const MEMBER_PATH = /^\/api\/v1\/spaces\/[^/]+\/members\/[^/]+$/;
const MEMBER_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
const SPACE_LIST_PATH = /^\/api\/v1\/spaces$/;

interface Pair {
  anna: Person;
  ben: Person;
  space: SpaceSeed;
  bensPage: Page;
}

/** Anna creates a Space, Ben joins; afterwards Anna is on the member list, which Ben already shows. */
async function spaceWithMember(page: Page, newSession: () => Promise<Page>): Promise<Pair> {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(bensPage, "members");
  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();
  return { anna, ben, space, bensPage };
}

test("roles: once appointed Admin, a member sees the settings", async ({ page, newSession }) => {
  const { anna, ben, bensPage } = await spaceWithMember(page, newSession);

  // As a plain member: no settings, no invitations, no actions on others.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-settings")).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-invitations")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  // Anna's row is complete before the test checks what is missing from it.
  await expect(memberRow(bensPage, anna).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
  // Every member sees the addresses of the others, as in a company's directory, a plain member as well.
  await expect(ownMemberRow(bensPage).getByTestId("member-email")).toHaveText(ben.email);
  await expect(memberRow(bensPage, anna).getByTestId("member-email")).toHaveText(anna.email);
  await expect(memberRow(page, ben).getByTestId("member-email")).toHaveText(ben.email);

  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "admin");
  // Whoever promotes others is not asked for confirmation.
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);

  await bensPage.reload();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("space-settings-form")).toBeVisible();
  // Deleting stays reserved for Owners, as does every action on an Owner.
  await expect(bensPage.getByTestId("danger-zone")).toHaveCount(0);
  await openView(bensPage, "members");
  // Anna's row is complete, and an Admin gets no menu on an Owner's row either.
  await expect(memberRow(bensPage, anna).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(ownMemberRow(bensPage).getByTestId("member-menu")).toBeVisible();
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
});

test("appointing an Owner tells every Owner by email", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space } = await spaceWithMember(page, newSession);
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // The notice goes to the address the account holds (specification 5.3).
  const link = `${new URL(page.url()).origin}/s/${space.slug}`;
  for (const person of [anna, ben]) {
    expect(linkIn(await mailWithLinkTo(person.email, link), link)).toBe(link);
  }
});

test("the response to an action shows in the list immediately, even if the reload hangs", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { ben } = await spaceWithMember(page, newSession);
  const release = await holdReads(page, MEMBER_LIST_PATH);

  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "admin");

  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-deactivate").click();
  await expect(page.getByTestId("toast-status-changed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveAttribute("data-status", "deactivated");

  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-member-removed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  // The menu that focus should return to went with Ben's row: focus is on the menu of the row that is now there.
  await expect(ownMemberRow(page).getByTestId("member-menu")).toBeFocused();

  await release();
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});

test("the only Owner can neither demote themselves nor leave the Space", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "members");
  const own = ownMemberRow(page);
  guard.allowStatus(409, MEMBER_PATH);

  // The confirmation prompt is confirmed, the server refuses: the message names the reason, the role stays.
  await own.getByTestId("member-menu").click();
  await roleOption(page, "member").click();
  await confirmAlert(page);
  await expect(errorToast(page, "last_owner")).toBeVisible();
  await expect(page.getByTestId("member-list")).toHaveAttribute("aria-busy", "false");
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");

  // The server has not changed anything either. The reload also clears away the message of the first attempt.
  await page.reload();
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(errorToast(page)).toHaveCount(0);

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-leave").click();
  const refused = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && MEMBER_PATH.test(new URL(response.url()).pathname),
  );
  await confirmAlert(page);
  expect(((await (await refused).json()) as { code: string }).code).toBe("last_owner");
  // Only once the page has processed the refusal does it count that it is still in the Space.
  await expect(errorToast(page, "last_owner")).toBeVisible();
  await expect(page.getByTestId("member-list")).toHaveAttribute("aria-busy", "false");
  await expectInSpace(page, space);
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");

  await page.reload();
  await expectInSpace(page, space);
  await expect(ownMemberRow(page).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");
});

test("whoever demotes their own role is asked first", async ({ page, newSession }) => {
  const { ben } = await spaceWithMember(page, newSession);
  const own = ownMemberRow(page);
  // With a second Owner, the first may go. The reload clears away the message about it: the next one then concerns
  // one's own role.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await page.reload();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(page.getByTestId("toast-role-changed")).toHaveCount(0);
  let changes = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      changes += 1;
    }
  });

  // "Cancel" changes nothing and sends nothing; focus is back on the row's menu.
  await own.getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await cancelAlert(page);
  await expect(own.getByTestId("member-menu")).toBeFocused();
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  expect(changes).toBe(0);

  await own.getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "admin");
  expect(changes).toBe(1);
  // One's own role applies across the whole interface without reloading: the Owner's row no longer has a menu for her.
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
  await expect(own.getByTestId("member-menu")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-menu")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
});

test("a member leaves the Space", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const { ben, space, bensPage } = await spaceWithMember(page, newSession);
  const own = ownMemberRow(bensPage);
  // Anna was at Ben's menu and then gave up focus, as with a click into empty space.
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.keyboard.press("Escape");
  await expect(memberRow(page, ben).getByTestId("member-menu")).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // "Cancel" leaves everything as it is; focus is back on the menu the confirmation prompt came from.
  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await cancelAlert(bensPage);
  await expect(own.getByTestId("member-menu")).toBeFocused();
  await expectInSpace(bensPage, space);

  // The Space goes from the list before the page does, all the more so when the browser is late with the step back.
  await expectLayersClosed(bensPage);
  await delayStepsBack(bensPage);
  await bensPage.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="space-not-found"]') !== null) {
        document.documentElement.dataset.notFound = "shown";
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await confirmAlert(bensPage);
  await expectStepBack(bensPage);
  await expect(bensPage.getByTestId("toast-space-left")).toBeVisible();
  // The start page is shown, the Space has disappeared from the rail, and "not found" does not flash up.
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
  await expect(bensPage.locator("html")).not.toHaveAttribute("data-not-found", "shown");
  // Ben's row disappears for Anna without her focus jumping to the next row unasked.
  await expect(memberRow(page, ben)).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  await bensPage.reload();
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);

  await page.reload();
  await expect(ownMemberRow(page)).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});

test("the display name applies only in this Space", async ({ page, newSession }) => {
  const { ben, bensPage } = await spaceWithMember(page, newSession);
  const own = ownMemberRow(bensPage);
  const alias = { name: `${ben.name} im Space` };

  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-rename").click();
  await expect(bensPage.getByTestId("display-name-dialog")).toBeVisible();
  await expect(bensPage.getByTestId("display-name-input")).toHaveValue("");
  await bensPage.getByTestId("display-name-input").fill(alias.name);
  await bensPage.getByTestId("display-name-submit").click();

  await expect(bensPage.getByTestId("toast-display-name-saved")).toBeVisible();
  await expect(bensPage.getByTestId("display-name-dialog")).toBeHidden();
  await expect(memberRow(bensPage, alias)).toHaveAttribute("data-self", "true");
  // The dialog came from the row's menu; focus returns there.
  await expect(own.getByTestId("member-menu")).toBeFocused();

  // Others see the display name; the profile keeps the actual name.
  await page.reload();
  await expect(memberRow(page, alias)).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  await bensPage.reload();
  await expect(memberRow(bensPage, alias)).toHaveAttribute("data-self", "true");
  await bensPage.getByTestId("account-menu").click();
  await expect(bensPage.getByTestId("account-name")).toHaveText(ben.name);
  await bensPage.keyboard.press("Escape");

  // When empty, the name from the profile applies again.
  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-rename").click();
  await expect(bensPage.getByTestId("display-name-input")).toHaveValue(alias.name);
  await bensPage.getByTestId("display-name-input").fill("");
  await bensPage.getByTestId("display-name-submit").click();
  await expect(bensPage.getByTestId("display-name-dialog")).toBeHidden();
  await expect(memberRow(bensPage, ben)).toHaveAttribute("data-self", "true");
});

test('unsaved input in the "Display name" dialog: closing asks for confirmation', async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  await openView(page, "members");
  const own = ownMemberRow(page);

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();

  // Without input, the dialog closes without a confirmation prompt.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  await expect(own.getByTestId("member-menu")).toBeFocused();

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await page.getByTestId("display-name-input").fill("Entwurf");

  // "Cancel" in the confirmation prompt leaves the dialog open with the input.
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();
  await expect(page.getByTestId("display-name-input")).toHaveValue("Entwurf");

  // Once confirmed, it closes; nothing was saved, and focus is back on the row's menu.
  await page.keyboard.press("Escape");
  await confirmAlert(page);
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expect(own.getByTestId("member-menu")).toBeFocused();
  await expect(memberRow(page, person)).toHaveAttribute("data-self", "true");
  await expect(page.getByTestId("toast-display-name-saved")).toHaveCount(0);
});

test('if the "Display name" dialog cannot be rendered, the page stays usable', async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  await openView(page, "members");
  // The list delivers an entry the form cannot process: in the contract, the display name is never null.
  await page.route(
    (url) => MEMBER_LIST_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      const list = (await response.json()) as { items: Record<string, unknown>[] };
      const items = list.items.map((member) => ({ ...member, displayName: null }));
      await route.fulfill({ response, json: { ...list, items } });
    },
  );
  await page.reload();
  const own = ownMemberRow(page);
  await expect(own).toBeVisible();
  guard.allowConsole(/TypeError/);

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  // The error stays in the dialog: the dialog shows it, and the list behind it stays in place.
  const dialog = page.getByTestId("display-name-dialog");
  await expect(dialog.getByTestId("error-panel")).toBeVisible();
  await expect(dialog.getByTestId("display-name-input")).toHaveCount(0);
  await expect(page.getByTestId("member-list")).toBeVisible();
  await expect(page.getByTestId("app-shell")).toBeVisible();

  // Closing works without a confirmation prompt, and the row is usable again afterwards.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  await own.getByTestId("member-menu").click();
  await expect(page.getByTestId("member-leave")).toBeVisible();
});

test("a removed member no longer sees the Space after reloading", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const { ben, space, bensPage } = await spaceWithMember(page, newSession);

  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-member-removed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  await expect(page.getByTestId("member-row")).toHaveCount(1);

  await bensPage.reload();
  await expect(bensPage.getByTestId("space-not-found")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
  await expect(bensPage.getByTestId("member-row")).toHaveCount(0);
  // The start page no longer leads there.
  await bensPage.getByTestId("space-not-found-home").click();
  await expect(bensPage.getByTestId("start")).toBeVisible();
});

test("a tab asks for nothing more in a Space its person is removed from, even for a reload that was still to come", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithMember(page, newSession);
  const { spaceId, name } = await mainChannel(page, space);
  // Next to the list of groups, a channel shows its workflows, which reload the same way.
  await openConversation(bensPage, name);
  await expect(bensPage.getByTestId("composer")).toHaveAttribute("data-workflows", "settled");
  const member = `/api/v1/spaces/${spaceId}/members/${await ownMemberId(bensPage, space)}`;
  // What Ben's tab reloads spread out waits the whole second, and his new list of Spaces takes longer than that.
  await bensPage.evaluate(() => {
    Math.random = () => 0.999;
  });
  const asked = bensPage.waitForRequest((request) => SPACE_LIST_PATH.test(new URL(request.url()).pathname));
  const release = await holdReads(bensPage, SPACE_LIST_PATH);
  await call(page, "PATCH", member, { role: "admin" });
  await asked;
  // What reloads without a delay is through.
  await bensPage.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  await call(page, "DELETE", member);

  // The reloads are due while the tab still shows the Space. The answer to one would be a 404, which fails the test.
  await bensPage.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1500)));
  await expect(bensPage.getByTestId("composer")).toBeVisible();
  await release();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
});

test("if an action fails on an outdated version, the list then shows the server's version", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { ben, bensPage } = await spaceWithMember(page, newSession);
  // Anna's page hears no events: she learns what Ben is about to do only when she reloads herself.
  await muteEvents(page);
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();

  // Ben leaves; Anna's list knows nothing about it.
  await ownMemberRow(bensPage).getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(memberRow(page, ben)).toBeVisible();

  // Anna's action on Ben's row fails. The message alone would leave the row in place; the list reloads.
  guard.allowStatus(404, MEMBER_PATH);
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-deactivate").click();
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await expect(page.getByTestId("toast-status-changed")).toHaveCount(0);
});

test("removing, leaving and deactivating name the private channels that go along beforehand", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { ben, space, bensPage } = await spaceWithMember(page, newSession);
  // Ben alone in two private channels, and in a third together with Anna: only the first two depend on him.
  await createChannel(bensPage, space, "versteck", { private: true });
  await createChannel(bensPage, space, "keller", { private: true });
  const shared = await createChannel(bensPage, space, "runde", { private: true });
  await addToChannel(bensPage, shared, await ownMemberId(page, space));

  // Anna is told before removing him; she cancels.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  const dialog = page.getByTestId("alert-dialog");
  await expect(dialog).toContainText(ben.name);
  await expect(dialog).toContainText("Damit werden auch 2 private Channels gelöscht, die kein anderes Mitglied haben.");
  await cancelAlert(page);

  // Ben is told before leaving; he stays.
  await ownMemberRow(bensPage).getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await expect(bensPage.getByTestId("alert-dialog")).toContainText("2 private Channels gelöscht");
  await cancelAlert(bensPage);

  // Deactivating asks only because of the channels it leaves without an active person; a bot no longer counts.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-deactivate").click();
  await expect(dialog).toContainText("2 private Channels haben danach keine aktive Person mehr.");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-status-changed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveAttribute("data-status", "deactivated");

  // A deactivated member still takes the channels only he belongs to along.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  await expect(dialog).toContainText("2 private Channels gelöscht");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-member-removed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
});

test("a dialog without private channels to name says nothing about them", async ({ page, newSession }) => {
  const { ben } = await spaceWithMember(page, newSession);

  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  const dialog = page.getByTestId("alert-dialog");
  await expect(dialog).toContainText(ben.name);
  await expect(dialog).not.toContainText("private Channels");
  await cancelAlert(page);
});

/** Ben, made an Admin by Anna, creates an invitation link and invites somebody by email, whose address comes back. */
async function inviteAsAdmin(page: Page, { ben, bensPage }: Pair): Promise<string> {
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "admin");
  await bensPage.reload();
  await openView(bensPage, "invitations");
  await createInvitationLink(bensPage);
  const { email } = newPerson();
  await inviteByEmail(bensPage, email);
  return email;
}

test("whoever removes an Admin is offered to revoke their open invitations, checked beforehand", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const pair = await spaceWithMember(page, newSession);
  const { ben } = pair;
  const menu = memberRow(page, ben).getByTestId("member-menu");
  const dialog = page.getByTestId("alert-dialog");
  const choice = dialog.getByTestId("alert-choice");

  // Without an open invitation of Ben's there is nothing to offer; the link he joined through is Anna's.
  await menu.click();
  await page.getByTestId("member-remove").click();
  await expect(dialog).toContainText(ben.name);
  await expect(choice).toHaveCount(0);
  await cancelAlert(page);

  const invited = await inviteAsAdmin(page, pair);
  await menu.click();
  await page.getByTestId("member-remove").click();
  // Focus starts on the choice, so that a screen reader says what it is about and that it is checked.
  await expect(choice).toHaveAccessibleName("Auch 2 offene Einladungen und Links dieser Person zurückziehen");
  await expect(choice).toBeFocused();
  await expect(choice).toBeChecked();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-member-removed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);

  // Only Anna's own link is left.
  await openView(page, "invitations");
  await expect(linkRow(page)).toHaveCount(1);
  await expect(invitationRow(page, invited)).toHaveCount(0);
  await expect(page.getByTestId("invitation-row")).toHaveCount(1);
});

test("the invitations of a plain member who is removed stay unless the box is checked", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const pair = await spaceWithMember(page, newSession);
  const { ben } = pair;
  const invited = await inviteAsAdmin(page, pair);
  const menu = memberRow(page, ben).getByTestId("member-menu");
  await menu.click();
  await roleOption(page, "member").click();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");

  await menu.click();
  await page.getByTestId("member-remove").click();
  await expect(page.getByTestId("alert-choice")).not.toBeChecked();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-member-removed")).toBeVisible();

  await openView(page, "invitations");
  await expect(invitationRow(page, invited)).toBeVisible();
  await expect(linkRow(page)).toHaveCount(2);
});

test("another click while the member is still being looked up asks only once, and focus returns to the menu", async ({
  page,
  newSession,
}) => {
  const { ben } = await spaceWithMember(page, newSession);
  let lookups = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && MEMBER_PATH.test(new URL(request.url()).pathname)) {
      lookups += 1;
    }
  });
  const release = await holdReads(page, MEMBER_PATH);

  const menu = memberRow(page, ben).getByTestId("member-menu");
  await menu.click();
  await page.getByTestId("member-remove").click();
  await menu.click();
  await page.getByTestId("member-remove").click();
  await release();

  await cancelAlert(page);
  await expect(menu).toBeFocused();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  expect(lookups).toBe(1);
  await expect(memberRow(page, ben)).toHaveCount(1);
});

test("a deactivated member loses access and gets it back on activation", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { ben, space, bensPage } = await spaceWithMember(page, newSession);

  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-deactivate").click();
  await expect(page.getByTestId("toast-status-changed")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveAttribute("data-status", "deactivated");
  await expect(memberRow(page, ben).getByTestId("member-status")).toBeVisible();
  await bensPage.reload();
  await expect(bensPage.getByTestId("space-not-found")).toBeVisible();

  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-activate").click();
  await expect(memberRow(page, ben)).toHaveAttribute("data-status", "active");
  await expect(memberRow(page, ben).getByTestId("member-status")).toHaveCount(0);
  await bensPage.reload();
  await expectInSpace(bensPage, space);
});

test('"Try again" does not drop focus, even when the view gives way to the loading indicator for it', async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  let failing = true;
  await page.route(
    (url) => MEMBER_LIST_PATH.test(url.pathname),
    async (route) => {
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      await route.fallback();
    },
  );
  guard.allowStatus(500, MEMBER_LIST_PATH);
  await openView(page, "members");
  const region = page.getByTestId("members-region");
  const retry = region.getByTestId("error-panel").getByRole("button");
  await expect(retry).toBeVisible({ timeout: 20_000 });

  // If the new attempt fails too, focus is back on "Try again".
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(region.getByTestId("members-pending")).toBeVisible();
  await expect(region).toBeFocused();
  await expect(retry).toBeFocused({ timeout: 20_000 });

  // If it succeeds, focus is on the first interactive element of the list.
  failing = false;
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await expect(ownMemberRow(page).getByTestId("member-name")).toBeFocused();
});
