import { memberRow, openProfile, openView, ownMemberRow, roleOption } from "./support/app.ts";
import { expectConversation, messageAt, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, expectSignInRefused, signIn } from "./support/sign-in.ts";

// Deleting one's own account.
const ACCOUNT_DELETION_PATH = /^\/api\/v1\/account\/deletion$/;

test("the only Owner of a Space can delete their account only once there is another one", async ({
  page,
  newSession,
}) => {
  const { ben, space } = await spaceWithTwo(page, newSession);

  await openProfile(page);
  await page.getByTestId("delete-account").click();
  await expect(page.getByTestId("delete-account-blocked")).toBeVisible();
  const blocking = page.getByTestId("delete-account-blocking-space");
  await expect(blocking).toHaveCount(1);
  await expect(blocking).toHaveText(space.name);
  await expect(page.getByTestId("delete-account-confirmation")).toHaveCount(0);

  // The link leads to the members, where another Owner can be appointed.
  await blocking.click();
  await expect(page.getByTestId("delete-account-dialog")).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/members$`));
  await expect(ownMemberRow(page)).toBeVisible();

  // Once Ben is Owner, the account can be deleted: the dialog asks for the address.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await openProfile(page);
  await page.getByTestId("delete-account").click();
  await expect(page.getByTestId("delete-account-confirmation")).toBeVisible();
  await expect(page.getByTestId("delete-account-blocked")).toHaveCount(0);
});

test("if two Owners delete their accounts shortly after each other, only one goes, and the other learns where they are now the only Owner", async ({
  page,
  newSession,
  guard,
}) => {
  // Anna ends up without a session; Ben gets the server's refusal.
  guard.allowSignedOut();
  guard.allowStatus(409, ACCOUNT_DELETION_PATH);
  const { anna, ben, bensPage, space } = await spaceWithTwo(page, newSession);
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // Both open the dialog while the other is still Owner, and type their address.
  for (const [who, person] of [
    [page, anna],
    [bensPage, ben],
  ] as const) {
    await openProfile(who);
    await who.getByTestId("delete-account").click();
    await expect(who.getByTestId("delete-account-confirmation")).toBeVisible();
    await who.getByTestId("delete-account-confirmation").fill(person.email);
  }
  await page.getByTestId("delete-account-submit").click();
  await expect(page.getByTestId("account-deleted")).toBeVisible();

  // Ben confirms afterwards: the server refuses, and the dialog names the Space in which Ben is now the only Owner.
  await bensPage.getByTestId("delete-account-submit").click();
  await expect(bensPage.getByTestId("delete-account-blocked")).toBeVisible();
  await expect(bensPage.getByTestId("delete-account-blocking-space")).toHaveText(space.name);
  await expect(bensPage.getByTestId("delete-account-confirmation")).toHaveCount(0);
});

test("a deleted account leaves its Spaces, what it wrote stays without a name, and it can no longer sign in", { tag: "@keycloak" }, async ({
  page,
  newSession,
  guard,
}) => {
  // Ben ends up without a session and is sent to sign-in.
  guard.allowSignedOut();
  const { anna, ben, bensPage, main } = await spaceWithTwo(page, newSession);
  const written = await sendMessage(bensPage, "Bis bald");
  const seq = Number(await written.getAttribute("data-seq"));
  await expect(messageAt(page, seq).getByTestId("message-author")).toHaveText(ben.name);

  await openProfile(bensPage);
  await bensPage.getByTestId("delete-account").click();
  const confirmation = bensPage.getByTestId("delete-account-confirmation");
  const submit = bensPage.getByTestId("delete-account-submit");
  await expect(confirmation).toBeVisible();
  await expect(submit).toBeDisabled();
  await confirmation.fill(anna.email);
  await expect(submit).toBeDisabled();
  // Upper and lower case do not matter, as on the server.
  await confirmation.fill(ben.email.toUpperCase());
  await submit.click();
  await expect(bensPage.getByTestId("account-deleted")).toBeVisible();

  // A job does the rest: afterwards Ben's message carries no name, and he is no longer a member.
  await expect(async () => {
    await page.reload();
    await expectConversation(page, main.name);
    await expect(messageAt(page, seq).getByTestId("message-author")).toHaveText("Gelöschter Nutzer", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(messageAt(page, seq).getByTestId("message-body")).toHaveText("Bis bald");
  // Not just without a name: Ben's row is gone entirely, Anna is listed alone.
  await openView(page, "members");
  await expect(ownMemberRow(page)).toBeVisible();
  await expect(page.getByTestId("member-row")).toHaveCount(1);

  // Ben signs in no more; where Keycloak runs, he is deleted there too, along with his session.
  guard.allowStatus(401, "/auth/sign-ins");
  await bensPage.goto("/");
  await expectSignInPage(bensPage);
  await signIn(bensPage, ben);
  await expectSignInRefused(bensPage);
});
