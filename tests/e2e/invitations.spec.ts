import type { Page } from "@playwright/test";
import {
  acceptInvitation,
  addMember,
  answerName,
  apiError,
  cancelAlert,
  chooseView,
  confirmAlert,
  createInvitationLink,
  createSpace,
  errorToast,
  expectInSpace,
  expectShell,
  holdReads,
  invitationLinksTo,
  invitationRow,
  inviteByEmail,
  linkRow,
  loseEvents,
  memberRow,
  muteEvents,
  openSpaceMenu,
  openView,
  ownMemberRow,
  railItem,
  signUp,
  spacePath,
  submitInvitationLink,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { completeRegistration, newPerson } from "./support/sign-in.ts";

// The invitations of a Space, resending them, the preview behind a link, and accepting them.
const SPACE_PATH = /^\/api\/v1\/spaces\/[^/]+$/;
const INVITATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations$/;
const INVITATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations\/[^/]+$/;
const DELIVERY_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations\/[^/]+\/deliveries$/;
const PREVIEW_PATH = /^\/api\/v1\/invitations\/[^/]+$/;
const ACCEPTANCE_PATH = /^\/api\/v1\/invitations\/[^/]+\/acceptance$/;
const ACCOUNT_INVITATIONS_PATH = "/api/v1/account/invitations";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Collects the references of the error responses to calls whose path matches. */
function collectRequestIds(page: Page, path: RegExp): () => Promise<string[]> {
  const answers: Promise<{ requestId: string }>[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400 && path.test(new URL(response.url()).pathname)) {
      answers.push(response.json() as Promise<{ requestId: string }>);
    }
  });
  return async () => (await Promise.all(answers)).map((answer) => answer.requestId);
}

test("Invitation by email: the invited person joins via the link", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  const link = await inviteByEmail(page, ben.email);
  // The invitation is stored, not just displayed.
  await page.reload();
  await expect(invitationRow(page, ben.email)).toBeVisible();
  await expect(page.getByTestId("invitation-row")).toHaveCount(1);

  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation")).toBeVisible();
  await expect(bensPage).toHaveTitle(`Einladung zu ${space.name} · Nacho`);
  await bensPage.getByTestId("invitation-accept").click();
  await expectInSpace(bensPage, space);
  await expect(bensPage.getByTestId("toast-joined")).toBeVisible();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  // The Space stays in Ben's rail.
  await bensPage.reload();
  await expect(railItem(bensPage, space.slug)).toBeVisible();

  // After reloading, Anna sees Ben in the member list; the invitation is done.
  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toHaveAttribute("data-status", "active");
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");
  await expect(page.getByTestId("member-row")).toHaveCount(2);
  await openView(page, "invitations");
  // The list is loaded and empty; only then does the missing row for Ben count.
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  await expect(invitationRow(page, ben.email)).toHaveCount(0);

  // The same link takes Ben on into the Space instead of showing an error.
  await bensPage.goto(link);
  await expectInSpace(bensPage, space);
});

test("Invitation by email to someone without an account: registration leads back to the invitation", async ({
  page,
  newSession,
  guard,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  await openView(page, "invitations");
  const link = await inviteByEmail(page, ben.email);

  // Ben does not know Nacho: the link takes him to registration, then to the question for his name, then to the
  // invitation. His address is already filled in there because the invitation went to it.
  guard.allowSignedOut();
  const bensPage = await newSession();
  await bensPage.goto(link);
  await completeRegistration(bensPage, ben, { prefilled: true });
  await answerName(bensPage, ben);
  await expect(bensPage.getByTestId("invitation")).toBeVisible();
  await bensPage.getByTestId("invitation-accept").click();
  await expectInSpace(bensPage, space);
  await expectShell(bensPage, ben);

  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();
});

test("an invalid address shows as an error at the field only after submitting", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  let sent = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") {
      sent += 1;
    }
  });

  await page.getByTestId("invite-email").fill("keine-adresse");
  await expect(page.getByTestId("invite-email")).toHaveValue("keine-adresse");
  await expect(page.getByTestId("invite-email-error")).toHaveCount(0);
  await page.getByTestId("invite-email-submit").click();
  await expect(page.getByTestId("invite-email-error")).toHaveAttribute("data-code", "invalid");
  expect(sent).toBe(0);
  await expect(page.getByTestId("invitations-empty")).toBeVisible();

  // The client does not reject in advance what the server accepts: special characters before the @ are allowed.
  const address = `o'neil+e2e-${Date.now().toString(36)}@example.com`;
  await page.getByTestId("invite-email").fill(address);
  await page.getByTestId("invite-email-submit").click();
  await expect(invitationRow(page, address)).toBeVisible();
  await expect(page.getByTestId("invite-email-error")).toHaveCount(0);
  expect(sent).toBe(1);
});

test('"Resend" sends the invitation again', async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await openView(page, "invitations");
  await inviteByEmail(page, ben.email);
  const row = invitationRow(page, ben.email);

  await row.getByTestId("invitation-resend").click();
  await expect(page.getByTestId("toast-invitation-resent")).toBeVisible();
  // There is still one invitation, and it can still be used.
  await expect(page.getByTestId("invitation-row")).toHaveCount(1);
  await expect(row.getByTestId("invitation-resend")).toBeEnabled();

  // The mailbox holds two emails; the link from the newer one leads into the Space.
  const [latest] = await invitationLinksTo(ben.email, 2);
  expect(latest).toBeDefined();
  await acceptInvitation(bensPage, latest ?? "", space);

  await page.reload();
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
});

test("the invitation limit states the number and the period when inviting and when resending", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  const invited = newPerson();
  await inviteByEmail(page, invited.email);
  // From here on the server answers as if 200 invitations had already been sent today.
  guard.allowStatus(429, INVITATION_LIST_PATH);
  guard.allowStatus(429, DELIVERY_PATH);
  await page.route(
    (url) => INVITATION_LIST_PATH.test(url.pathname) || DELIVERY_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill(apiError(429, "limit_reached"));
      } else {
        await route.fallback();
      }
    },
  );

  const address = newPerson().email;
  await page.getByTestId("invite-email").fill(address);
  await page.getByTestId("invite-email-submit").click();
  const formError = page.getByTestId("invite-email-form-error");
  await expect(formError).toHaveAttribute("data-code", "limit_reached");
  await expect(formError).toContainText("200");
  await expect(formError).toContainText("24 Stunden");
  // The address stays in the field; nobody is invited.
  await expect(page.getByTestId("invite-email")).toHaveValue(address);
  await expect(invitationRow(page, address)).toHaveCount(0);

  await page.getByTestId("invite-link-submit").click();
  const linkError = page.getByTestId("invite-link-error");
  await expect(linkError).toHaveAttribute("data-code", "limit_reached");
  await expect(linkError).toContainText("200");
  await expect(page.getByTestId("created-link")).toHaveCount(0);

  await invitationRow(page, invited.email).getByTestId("invitation-resend").click();
  const toast = errorToast(page, "limit_reached");
  await expect(toast).toContainText("200");
  await expect(toast).toContainText("24 Stunden");
  await expect(page.getByTestId("toast-invitation-resent")).toHaveCount(0);
});

test('after revoking, focus moves to the "Revoke" button of the next invitation, after the last one to the list', async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  const invited = newPerson();
  await inviteByEmail(page, invited.email);
  await createInvitationLink(page);
  await expect(page.getByTestId("invitation-row")).toHaveCount(2);

  // Via the keyboard: the confirmation prompt returns focus to the button whose row then disappears.
  await invitationRow(page, invited.email).getByTestId("invitation-revoke").focus();
  await page.keyboard.press("Enter");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-invitation-revoked")).toBeVisible();
  await expect(invitationRow(page, invited.email)).toHaveCount(0);
  await expect(linkRow(page).getByTestId("invitation-revoke")).toBeFocused();

  await page.keyboard.press("Enter");
  await confirmAlert(page);
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  await expect(page.getByTestId("invitations-region")).toBeFocused();
});

test("new and revoked invitations show in the list immediately, even while reloading hangs", async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  const release = await holdReads(page, INVITATION_LIST_PATH);

  const invited = newPerson();
  await inviteByEmail(page, invited.email);
  await createInvitationLink(page);
  await expect(linkRow(page)).toHaveCount(1);
  await expect(page.getByTestId("invitation-row")).toHaveCount(2);

  await invitationRow(page, invited.email).getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-invitation-revoked")).toBeVisible();
  await expect(invitationRow(page, invited.email)).toHaveCount(0);
  await expect(page.getByTestId("invitation-row")).toHaveCount(1);

  await release();
  await expect(linkRow(page)).toHaveCount(1);
  await expect(page.getByTestId("invitation-row")).toHaveCount(1);
});

test("an invitation to a different address cannot be accepted", async ({ page, newSession, guard }) => {
  const anna = newPerson();
  const invited = newPerson();
  const carla = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  await openView(page, "invitations");
  const link = await inviteByEmail(page, invited.email);

  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  guard.allowStatus(403, PREVIEW_PATH);
  const requestIds = collectRequestIds(carlasPage, PREVIEW_PATH);
  await carlasPage.goto(link);

  // The page names the address Carla is signed in with and offers to sign out; it shows nothing of the Space.
  await expect(carlasPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "notForYou");
  await expect(carlasPage.getByTestId("invitation-problem")).toContainText(carla.email);
  await expect(carlasPage.getByTestId("invitation-accept")).toHaveCount(0);
  await expect(railItem(carlasPage, space.slug)).toHaveCount(0);
  // The reference of the rejection is shown alongside, for asking support.
  const reference = await carlasPage.getByTestId("invitation-problem-reference").getAttribute("data-request-id");
  expect(await requestIds()).toContain(reference);
  await expect(carlasPage.getByTestId("invitation-problem-reference")).toContainText(reference ?? "");

  guard.allowSignedOut();
  await carlasPage.getByTestId("invitation-problem").getByTestId("sign-out").click();
  await expect(carlasPage.getByTestId("signed-out")).toBeVisible();

  // This does not use up the invitation.
  await page.reload();
  await expect(invitationRow(page, invited.email)).toBeVisible();
  await openView(page, "members");
  await expect(page.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});

test("an open invitation to one's own address can be accepted from the Space rail", async ({
  page,
  newSession,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const button = bensPage.getByTestId("account-invitations-button");
  await expect(button).toHaveAttribute("data-state", "loaded");
  await expect(button).toHaveAttribute("data-count", "0");

  await openView(page, "invitations");
  await inviteByEmail(page, ben.email);

  // Ben sees the invitation without reloading, on the counter in the Space rail.
  await expect(button).toHaveAttribute("data-count", "1");
  await button.click();
  const dialog = bensPage.getByTestId("account-invitations-dialog");
  const invitation = dialog.locator(`[data-testid="account-invitation"][data-space-name="${space.name}"]`);
  await expect(invitation).toBeVisible();
  await invitation.getByTestId("account-invitation-accept").click();

  await expectInSpace(bensPage, space);
  await expect(dialog).toBeHidden();
  await expect(button).toHaveAttribute("data-count", "0");
});

test("if the open invitations fail to load, the counter shows an error instead of zero", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  guard.allowStatus(500, ACCOUNT_INVITATIONS_PATH);
  await page.route(`**${ACCOUNT_INVITATIONS_PATH}*`, (route) => route.fulfill(apiError(500, "internal")));
  await page.reload();
  await expectShell(page, person);

  // The client retries several times on this error; until then the state is "loading", not "none".
  const button = page.getByTestId("account-invitations-button");
  await expect(button).toHaveAttribute("data-state", "error", { timeout: 20_000 });
  await expect(button).not.toHaveAttribute("data-count");

  // The dialog names the error with its reference; after a retry the counter is correct again as well.
  await button.click();
  const dialog = page.getByTestId("account-invitations-dialog");
  await expect(dialog.getByTestId("error-panel")).toContainText("e2e-internal");
  await page.unroute(`**${ACCOUNT_INVITATIONS_PATH}*`);
  await dialog.getByTestId("error-panel").getByRole("button").click();
  await expect(dialog.getByTestId("account-invitations-empty")).toBeVisible();
  await expect(button).toHaveAttribute("data-state", "loaded");
  await expect(button).toHaveAttribute("data-count", "0");
});

test("Invitation link: whoever has it joins", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  // The list includes the link but does not show it again.
  await expect(linkRow(page)).toHaveCount(1);
  await expect(page.getByTestId("created-link-url")).toHaveCount(0);

  await acceptInvitation(bensPage, link, space);

  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();
});

test("Invitation link with validity period and usage limit: copy, use, count", async ({
  context,
  page,
  newSession,
  baseURL,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await openView(page, "invitations");
  await expect(page.getByTestId("invitations-empty")).toBeVisible();

  // Unreadable input is an error at the field, but only after submitting.
  await page.getByTestId("invite-link-days").fill("bald");
  await page.getByTestId("invite-link-uses").fill("0");
  await expect(page.getByTestId("invite-link-uses")).toHaveValue("0");
  await expect(page.getByTestId("invite-link-days-error")).toHaveCount(0);
  await expect(page.getByTestId("invite-link-uses-error")).toHaveCount(0);
  await page.getByTestId("invite-link-submit").click();
  await expect(page.getByTestId("invite-link-days-error")).toBeVisible();
  await expect(page.getByTestId("invite-link-uses-error")).toBeVisible();
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(page.getByTestId("invitations-empty")).toBeVisible();

  await page.getByTestId("invite-link-days").fill("3");
  await page.getByTestId("invite-link-uses").fill("2");
  const before = Date.now();
  const link = await submitInvitationLink(page);
  const after = Date.now();

  // The list includes the link with its expiry and its usage limit, still unused.
  const row = linkRow(page);
  await expect(row).toHaveAttribute("data-max-uses", "2");
  await expect(row).toHaveAttribute("data-uses", "0");
  const expiresAt = Date.parse((await row.getAttribute("data-expires-at")) ?? "");
  // One minute of tolerance for the clocks of test and server.
  expect(expiresAt).toBeGreaterThanOrEqual(before + 3 * DAY_MS - 60_000);
  expect(expiresAt).toBeLessThanOrEqual(after + 3 * DAY_MS + 60_000);

  await page.getByTestId("created-link-copy").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

  await acceptInvitation(bensPage, link, space);
  await page.reload();
  await expect(linkRow(page)).toHaveAttribute("data-uses", "1");
  await expect(linkRow(page)).toHaveAttribute("data-max-uses", "2");
});

test("a link just created is not overwritten and does not get lost unnoticed", async ({
  context,
  page,
  baseURL,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await openView(page, "invitations");
  const first = await submitInvitationLink(page);

  // As long as the link is neither copied nor confirmed, no second one can be created; the page says why.
  await expect(page.getByTestId("invite-link-submit")).toBeDisabled();
  await expect(page.getByTestId("invite-link-pending")).toBeVisible();
  await expect(page.getByTestId("created-link-body")).toHaveAttribute("data-unsaved", "");

  // Leaving the view asks first. "Stay" keeps the link.
  await chooseView(page, "members");
  await cancelAlert(page);
  await expect(page.getByTestId("invitations")).toBeVisible();
  await expect(page.getByTestId("created-link-url")).toHaveValue(first);

  // Once copied, the link is saved: it stays visible, and the next one may be created.
  await page.getByTestId("created-link-copy").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  await expect(page.getByTestId("created-link-url")).toHaveValue(first);
  await expect(page.getByTestId("invite-link-pending")).toHaveCount(0);
  await expect(page.getByTestId("created-link-body")).not.toHaveAttribute("data-unsaved");
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();

  // The first link stays until the response brings the second.
  await page.getByTestId("invite-link-submit").click();
  await expect(page.getByTestId("created-link-url")).not.toHaveValue(first);
  await expect(linkRow(page)).toHaveCount(2);
  await expect(page.getByTestId("invite-link-submit")).toBeDisabled();

  // "Done" confirms the link as well; after that, switching the view proceeds without a confirmation prompt.
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
  await chooseView(page, "members");
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("a link just created disappears as soon as its invitation is revoked", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);
  await expect(page.getByTestId("invite-link-submit")).toBeDisabled();

  await linkRow(page).getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-invitation-revoked")).toBeVisible();
  // There is nothing left to save: no dead link to copy, no lock, and no confirmation prompt when leaving.
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
  await chooseView(page, "members");
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("a link just created disappears as soon as another tab revokes its invitation", async ({ context, page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);
  await expect(linkRow(page)).toBeVisible();

  const secondTab = await context.newPage();
  await secondTab.goto(spacePath(space.slug, "invitations"));
  await linkRow(secondTab).getByTestId("invitation-revoke").click();
  await confirmAlert(secondTab);
  await expect(secondTab.getByTestId("toast-invitation-revoked")).toBeVisible();

  // The first tab hears of it without reloading: the row disappears, and with it the link that no longer exists. There
  // is no lock left and no confirmation prompt when leaving.
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
  await chooseView(page, "members");
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("a tab that missed the revocation loses a link just created at its own attempt", async ({
  context,
  page,
  guard,
}) => {
  // The first tab misses the event about the revocation, as with a connection that lost it: it learns of it only
  // from its own attempt.
  await loseEvents(page, "invitations.changed");
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);

  const secondTab = await context.newPage();
  await secondTab.goto(spacePath(space.slug, "invitations"));
  await linkRow(secondTab).getByTestId("invitation-revoke").click();
  await confirmAlert(secondTab);
  await expect(secondTab.getByTestId("toast-invitation-revoked")).toBeVisible();

  // The first tab no longer finds the invitation: the row disappears, and with it the link that no longer exists.
  guard.allowStatus(404, INVITATION_PATH);
  await linkRow(page).getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expect(linkRow(page)).toHaveCount(0);
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
});

test("whoever leaves the view while the link is still being created is asked first", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");

  // The response with the link is still pending; only it contains the link's address.
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(
    (url) => INVITATION_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "POST") {
        await held;
      }
      await route.fallback();
    },
  );
  await page.getByTestId("invite-link-submit").click();
  await chooseView(page, "members");
  await cancelAlert(page);
  await expect(page.getByTestId("invitations")).toBeVisible();

  answer();
  await expect(page.getByTestId("created-link")).toBeVisible();
  await expect(linkRow(page)).toHaveCount(1);
});

test("if invitation links have been switched off in the meantime, the page shows it after the failed attempt", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  // The first tab hears no events: it learns what the second one changes only from the response to its own attempt.
  await muteEvents(page);
  await page.reload();
  await openView(page, "invitations");
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();

  // A second tab switches the links off; the first one knows nothing about it.
  const secondTab = await context.newPage();
  await secondTab.goto(spacePath(space.slug, "settings"));
  await secondTab.getByTestId("setting-invitationLinksEnabled").click();
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("toast-settings-saved")).toBeVisible();

  guard.allowStatus(403, INVITATION_LIST_PATH);
  await page.getByTestId("invite-link-submit").click();
  // After the rejection the page loads the state of the Space: instead of the form it shows the notice with the way
  // to the settings.
  await expect(page.getByTestId("invitation-links-disabled")).toBeVisible();
  await expect(page.getByTestId("invite-link-submit")).toHaveCount(0);
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(linkRow(page)).toHaveCount(0);
});

test("if the preview of an invitation fails to load, the window carries the title of the error", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  await expect(page).toHaveTitle(`Einladungen · ${space.name} · Nacho`);

  // An error that the page does not know as a state of the invitation and does not retry on its own.
  guard.allowStatus(403, PREVIEW_PATH);
  await page.route(
    (url) => PREVIEW_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(403, "forbidden")),
  );
  await page.goto(link);
  await expect(page.getByTestId("error-panel")).toHaveAttribute("data-code", "forbidden");
  await expect(page).toHaveTitle(/^(?!Einladungen).+ · Nacho$/);
});

test("whoever leaves the view with an uncopied link anyway has confirmed it", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);

  await chooseView(page, "members");
  await confirmAlert(page);
  await expect(page.getByTestId("members")).toBeVisible();
  // The link is gone; the invitation behind it stays in the list and can be revoked.
  await openView(page, "invitations");
  await expect(linkRow(page)).toHaveCount(1);
  await expect(page.getByTestId("created-link")).toHaveCount(0);
});

test("a new build does not reload the page while an uncopied link is shown", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  // With the test's clock, the build query and the repeated check run on demand.
  await page.clock.install();
  await page.reload();
  await expectShell(page, person);
  await openView(page, "invitations");
  const link = await submitInvitationLink(page);
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });

  // The server reports a newer build. The page asks every five minutes; the clock jumps there, the response itself
  // takes real time.
  await page.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = page.waitForResponse("**/api/version");
  await page.clock.fastForward("05:00");
  await answered;
  // It checks immediately and then again every minute whether someone is working right now: the uncopied link counts.
  await page.clock.fastForward("01:00");
  await page.clock.fastForward("01:00");
  await expect(page.getByTestId("created-link-url")).toHaveValue(link);
  expect(loads).toBe(0);

  // Counter-check: once the link is confirmed, the page reloads with the next check.
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  const reloaded = page.waitForEvent("load");
  await page.clock.fastForward("01:00");
  await reloaded;
  await expectShell(page, person);
  await expect(page.getByTestId("invitations")).toBeVisible();
  await expect(page.getByTestId("created-link")).toHaveCount(0);
});

test("a revoked invitation link is done", async ({ page, newSession, guard }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  const row = linkRow(page);

  // "Cancel" keeps the invitation; focus is back on the button that asked.
  await row.getByTestId("invitation-revoke").click();
  await cancelAlert(page);
  await expect(row.getByTestId("invitation-revoke")).toBeFocused();
  await expect(row).toHaveCount(1);

  await row.getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-invitation-revoked")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("invitations-empty")).toBeVisible();

  guard.allowStatus(410, PREVIEW_PATH);
  const requestIds = collectRequestIds(bensPage, PREVIEW_PATH);
  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "gone");
  await expect(bensPage.getByTestId("invitation-accept")).toHaveCount(0);
  // The reference of the rejection is shown alongside.
  const reference = await bensPage.getByTestId("invitation-problem-reference").getAttribute("data-request-id");
  expect(await requestIds()).toContain(reference);
  await bensPage.getByTestId("invitation-home").click();
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
});

test("whoever was removed comes back only through an invitation made after that", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  await acceptInvitation(bensPage, link, space);
  // An invitation to the address of a member goes out like any other; it is there to come back with, or so Ben thinks.
  const mailed = await inviteByEmail(page, ben.email);

  await openView(page, "members");
  await page.reload();
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-member-removed")).toBeVisible();

  // Both are still open, for anybody else. Ben learns that he needs a new one, and the Space rail offers him nothing.
  guard.allowStatus(403, PREVIEW_PATH);
  for (const old of [link, mailed]) {
    await bensPage.goto(old);
    await expect(bensPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "ended");
    await expect(bensPage.getByTestId("invitation-problem")).toContainText("Du brauchst eine neue Einladung");
    await expect(bensPage.getByTestId("invitation-accept")).toHaveCount(0);
  }
  await bensPage.getByTestId("invitation-home").click();
  await expect(bensPage.getByTestId("start")).toBeVisible();
  const offered = bensPage.getByTestId("account-invitations-button");
  await expect(offered).toHaveAttribute("data-state", "loaded");
  await expect(offered).toHaveAttribute("data-count", "0");

  // Sent again, the invitation by email counts from now on: Ben is offered it without reloading, and is back.
  await openView(page, "invitations");
  await invitationRow(page, ben.email).getByTestId("invitation-resend").click();
  await expect(page.getByTestId("toast-invitation-resent")).toBeVisible();
  await expect(offered).toHaveAttribute("data-count", "1");
  await offered.click();
  await bensPage.getByTestId("account-invitations-dialog").getByTestId("account-invitation-accept").click();
  await expectInSpace(bensPage, space);
});

test("whoever left comes back through a new link, not through the one they came with", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, newPerson());
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  await acceptInvitation(bensPage, link, space);

  await openView(bensPage, "members");
  await ownMemberRow(bensPage).getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("start")).toBeVisible();

  guard.allowStatus(403, PREVIEW_PATH);
  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "ended");

  await acceptInvitation(bensPage, await createInvitationLink(page), space);
});

test('a tampered invitation link shows "not found" without asking the API', async ({ page }) => {
  await signUp(page, newPerson());
  let asked = false;
  await page.route("**/api/v1/invitations/**", async (route) => {
    asked = true;
    await route.continue();
  });

  await page.goto("/invitations/abgeschnitten");
  await expect(page.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "notFound");
  expect(asked).toBe(false);
  // Without a response from the API there is no reference.
  await expect(page.getByTestId("invitation-problem-reference")).toHaveCount(0);
  await expect(page).toHaveTitle("Einladung nicht gefunden · Nacho");
});

test("if the account has no name, accepting an invitation says exactly that", async ({ page, newSession, guard }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  await inviteByEmail(page, ben.email);

  // This is how the server answers when the name is missing by now: 409 with the code `name_required`.
  guard.allowStatus(409, ACCEPTANCE_PATH);
  guard.allowStatus(409, /^\/api\/v1\/account\/invitations\/[^/]+\/acceptance$/);
  const refuse = async (target: Page) => {
    await target.route("**/acceptance", (route) => route.fulfill(apiError(409, "name_required")));
  };
  await refuse(bensPage);

  // Via the link.
  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation")).toBeVisible();
  await bensPage.getByTestId("invitation-accept").click();
  const panel = bensPage.getByTestId("invitation-accept-error").getByTestId("error-panel");
  await expect(panel).toHaveAttribute("data-code", "name_required");
  await expect(panel).toContainText("Namen");
  await expect(panel).toContainText("e2e-name_required");
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);

  // Via the open invitations in the Space rail.
  await bensPage.getByTestId("account-invitations-button").click();
  const dialog = bensPage.getByTestId("account-invitations-dialog");
  await dialog.getByTestId("account-invitation-accept").click();
  const note = dialog.getByTestId("account-invitation-error");
  await expect(note).toHaveAttribute("data-code", "name_required");
  await expect(note).toContainText("Namen");
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
});

test('"No access": a member can invite only once the Space allows it', async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  const carla = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  // The navigation does not offer Ben these views; their addresses show the frame and the notice, nothing else.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await bensPage.goto(spacePath(space.slug, "invitations"));
  await expect(bensPage.getByTestId("invitations").getByTestId("no-access")).toBeVisible();
  await expect(bensPage).toHaveTitle(`Einladungen · ${space.name} · Nacho`);
  await expect(bensPage.getByTestId("invite-email")).toHaveCount(0);
  await expect(bensPage.getByTestId("invite-link-submit")).toHaveCount(0);
  await expect(bensPage.getByTestId("invitation-row")).toHaveCount(0);
  await bensPage.goto(spacePath(space.slug, "settings"));
  await expect(bensPage.getByTestId("settings").getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("space-settings-form")).toHaveCount(0);
  await expect(bensPage.getByTestId("danger-zone")).toHaveCount(0);

  // Anna allows members to invite.
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // After reloading, Ben sees the view and invites Carla; the settings stay closed to him.
  await bensPage.reload();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("settings").getByTestId("no-access")).toBeVisible();
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-settings")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await openView(bensPage, "invitations");
  const link = await inviteByEmail(bensPage, carla.email);

  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await acceptInvitation(carlasPage, link, space);
  await expect(carlasPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
});

test("if the right to invite is gone by the time of resending, the page shows it after the failed attempt", async ({
  page,
  newSession,
  guard,
}) => {
  const ben = newPerson();
  const carla = newPerson();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  // Ben's page hears no events: he learns that he may no longer invite only from his own attempt.
  await muteEvents(bensPage);
  await bensPage.reload();
  await openView(bensPage, "invitations");
  await inviteByEmail(bensPage, carla.email);

  // The invitation is in Ben's list when the Space takes the right to invite away from members again.
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && SPACE_PATH.test(new URL(response.url()).pathname),
  );
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  expect((await saved).status()).toBe(200);

  guard.allowStatus(403, DELIVERY_PATH);
  guard.allowStatus(403, INVITATION_LIST_PATH);
  await invitationRow(bensPage, carla.email).getByTestId("invitation-resend").click();
  // The toast names the reason; the page reloads Ben's permissions and no longer offers the view.
  await expect(errorToast(bensPage, "forbidden")).toBeVisible();
  await expect(bensPage.getByTestId("invitations").getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("invite-email")).toHaveCount(0);
  await expect(bensPage.getByTestId("invitation-row")).toHaveCount(0);
});
