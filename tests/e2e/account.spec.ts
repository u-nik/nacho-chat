import { createSpace, memberRow, openProfile, openView, ownMemberRow, signUp } from "./support/app.ts";
import { expectConversation, messageAt, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, expectSignInRefused, newPerson, signIn } from "./support/keycloak.ts";

test("der einzige Owner eines Space löscht seinen Account erst, wenn es dort einen weiteren gibt", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);

  await openProfile(page);
  await page.getByTestId("delete-account").click();
  await expect(page.getByTestId("delete-account-blocked")).toBeVisible();
  const blocking = page.getByTestId("delete-account-blocking-space");
  await expect(blocking).toHaveCount(1);
  await expect(blocking).toHaveText(space.name);
  await expect(page.getByTestId("delete-account-confirmation")).toHaveCount(0);

  // Der Link führt zu den Mitgliedern, wo sich ein weiterer Owner ernennen lässt.
  await blocking.click();
  await expect(page.getByTestId("delete-account-dialog")).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/members$`));
  await expect(ownMemberRow(page)).toBeVisible();
});

test("ein gelöschter Account verlässt seine Spaces, was er schrieb, bleibt ohne Namen, und er meldet sich nicht mehr an", async ({
  page,
  newSession,
  guard,
}) => {
  // Ben ist am Ende ohne Session und wird zur Anmeldung geschickt.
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
  // Groß- und Kleinschreibung zählen nicht, wie am Server.
  await confirmation.fill(ben.email.toUpperCase());
  await submit.click();
  await expect(bensPage.getByTestId("account-deleted")).toBeVisible();

  // Den Rest erledigt ein Job: Danach steht an Bens Nachricht kein Name mehr, und er ist kein Mitglied mehr.
  await expect(async () => {
    await page.reload();
    await expectConversation(page, main.name);
    await expect(messageAt(page, seq).getByTestId("message-author")).toHaveText("Gelöschter Nutzer", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(messageAt(page, seq).getByTestId("message-body")).toHaveText("Bis bald");
  await openView(page, "members");
  await expect(ownMemberRow(page)).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);

  // Auch bei Keycloak ist Ben gelöscht, mit seiner Sitzung.
  await bensPage.goto("/");
  await expectSignInPage(bensPage);
  await signIn(bensPage, ben);
  await expectSignInRefused(bensPage);
});
