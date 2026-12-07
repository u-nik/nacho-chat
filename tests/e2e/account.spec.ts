import { memberRow, openProfile, openView, ownMemberRow, roleOption } from "./support/app.ts";
import { expectConversation, messageAt, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectSignInPage, expectSignInRefused, signIn } from "./support/keycloak.ts";

// Das Löschen des eigenen Accounts.
const ACCOUNT_DELETION_PATH = /^\/api\/v1\/account\/deletion$/;

test("der einzige Owner eines Space löscht seinen Account erst, wenn es dort einen weiteren gibt", async ({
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

  // Der Link führt zu den Mitgliedern, wo sich ein weiterer Owner ernennen lässt.
  await blocking.click();
  await expect(page.getByTestId("delete-account-dialog")).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/members$`));
  await expect(ownMemberRow(page)).toBeVisible();

  // Ist Ben Owner, lässt sich der Account löschen: Der Dialog fragt nach der Adresse.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await openProfile(page);
  await page.getByTestId("delete-account").click();
  await expect(page.getByTestId("delete-account-confirmation")).toBeVisible();
  await expect(page.getByTestId("delete-account-blocked")).toHaveCount(0);
});

test("löschen zwei Owner ihre Accounts kurz nacheinander, geht nur einer, und der andere erfährt, wo er jetzt einziger Owner ist", async ({
  page,
  newSession,
  guard,
}) => {
  // Anna ist am Ende ohne Session; Ben bekommt die Ablehnung des Servers.
  guard.allowSignedOut();
  guard.allowStatus(409, ACCOUNT_DELETION_PATH);
  const { anna, ben, bensPage, space } = await spaceWithTwo(page, newSession);
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // Beide öffnen den Dialog, solange der andere noch Owner ist, und tippen ihre Adresse.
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

  // Ben bestätigt danach: Der Server lehnt ab, und der Dialog nennt den Space, in dem Ben jetzt einziger Owner ist.
  await bensPage.getByTestId("delete-account-submit").click();
  await expect(bensPage.getByTestId("delete-account-blocked")).toBeVisible();
  await expect(bensPage.getByTestId("delete-account-blocking-space")).toHaveText(space.name);
  await expect(bensPage.getByTestId("delete-account-confirmation")).toHaveCount(0);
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
  // Nicht nur ohne Namen: Bens Zeile ist ganz fort, Anna steht allein da.
  await openView(page, "members");
  await expect(ownMemberRow(page)).toBeVisible();
  await expect(page.getByTestId("member-row")).toHaveCount(1);

  // Auch bei Keycloak ist Ben gelöscht, mit seiner Sitzung.
  await bensPage.goto("/");
  await expectSignInPage(bensPage);
  await signIn(bensPage, ben);
  await expectSignInRefused(bensPage);
});
