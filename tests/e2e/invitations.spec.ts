import {
  acceptInvitation,
  answerName,
  confirmAlert,
  createInvitationLink,
  createSpace,
  expectInSpace,
  expectShell,
  invitationRow,
  inviteByEmail,
  memberRow,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { completeRegistration, newPerson } from "./support/keycloak.ts";

test("Einladung per E-Mail: Die eingeladene Person tritt über den Link bei", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  const link = await inviteByEmail(page, ben.email);
  await expect(page.getByTestId("toast-invitation-sent")).toBeVisible();

  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation")).toBeVisible();
  await bensPage.getByTestId("invitation-accept").click();
  await expectInSpace(bensPage, space);
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  // Der Space bleibt in Bens Leiste.
  await bensPage.reload();
  await expect(railItem(bensPage, space.slug)).toBeVisible();

  // Anna sieht Ben nach dem Neuladen in der Mitgliederliste; die Einladung ist erledigt.
  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toHaveAttribute("data-status", "active");
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");
  await expect(page.getByTestId("member-row")).toHaveCount(2);
  await openView(page, "invitations");
  await expect(invitationRow(page, ben.email)).toHaveCount(0);

  // Derselbe Link führt Ben weiter in den Space, statt einen Fehler zu zeigen.
  await bensPage.goto(link);
  await expectInSpace(bensPage, space);
});

test("Einladung per E-Mail an jemanden ohne Account: Die Registrierung führt zur Einladung zurück", async ({
  page,
  newSession,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  await openView(page, "invitations");
  const link = await inviteByEmail(page, ben.email);

  // Ben kennt Nacho nicht: Der Link führt ihn zur Registrierung, danach zur Frage nach dem Namen, dann zur Einladung.
  // Seine Adresse steht dort schon, weil die Einladung an sie ging.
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

test("eine Einladung an eine andere Adresse lässt sich nicht annehmen", async ({ page, newSession }) => {
  const anna = newPerson();
  const invited = newPerson();
  const carla = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  await openView(page, "invitations");
  const link = await inviteByEmail(page, invited.email);

  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await carlasPage.goto(link);

  // Die Seite nennt die Adresse, mit der Carla angemeldet ist, und bietet das Abmelden an; vom Space zeigt sie nichts.
  await expect(carlasPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "notForYou");
  await expect(carlasPage.getByTestId("invitation-problem")).toContainText(carla.email);
  await expect(carlasPage.getByTestId("invitation-accept")).toHaveCount(0);
  await expect(railItem(carlasPage, space.slug)).toHaveCount(0);
  await carlasPage.getByTestId("invitation-problem").getByTestId("sign-out").click();
  await expect(carlasPage.getByTestId("signed-out")).toBeVisible();

  // Die Einladung ist dadurch nicht verbraucht.
  await page.reload();
  await expect(invitationRow(page, invited.email)).toBeVisible();
  await openView(page, "members");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});

test("eine offene Einladung an die eigene Adresse lässt sich aus der Space-Leiste annehmen", async ({
  page,
  newSession,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await expect(bensPage.getByTestId("account-invitations-button")).toHaveAttribute("data-count", "0");

  await openView(page, "invitations");
  await inviteByEmail(page, ben.email);

  // Ohne neues Echtzeit-Event in M1 sieht Ben die Einladung nach dem Neuladen: auf der Startseite und am Zähler.
  await bensPage.reload();
  await expect(bensPage.getByTestId("account-invitations-button")).toHaveAttribute("data-count", "1");
  await bensPage.getByTestId("account-invitations-button").click();
  const dialog = bensPage.getByTestId("account-invitations-dialog");
  const invitation = dialog.locator(`[data-testid="account-invitation"][data-space-name="${space.name}"]`);
  await expect(invitation).toBeVisible();
  await invitation.getByTestId("account-invitation-accept").click();

  await expectInSpace(bensPage, space);
  await expect(dialog).toBeHidden();
  await expect(bensPage.getByTestId("account-invitations-button")).toHaveAttribute("data-count", "0");
});

test("Einladungslink: Wer ihn hat, tritt bei", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  // Die Liste führt den Link, zeigt ihn aber nicht noch einmal.
  await expect(page.locator('[data-testid="invitation-row"][data-kind="link"]')).toHaveCount(1);
  await expect(page.getByTestId("created-link-url")).toHaveCount(0);

  await acceptInvitation(bensPage, link, space);

  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();
});

test("ein zurückgezogener Einladungslink ist erledigt", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  const row = page.locator('[data-testid="invitation-row"][data-kind="link"]');
  await row.getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-invitation-revoked")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("invitations-empty")).toBeVisible();

  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "gone");
  await expect(bensPage.getByTestId("invitation-accept")).toHaveCount(0);
  await bensPage.getByTestId("invitation-home").click();
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
});

test("ein verfälschter Einladungslink zeigt „nicht gefunden“, ohne die API zu fragen", async ({ page }) => {
  await signUp(page, newPerson());
  let asked = false;
  await page.route("**/api/v1/invitations/**", async (route) => {
    asked = true;
    await route.continue();
  });

  await page.goto("/invitations/abgeschnitten");
  await expect(page.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "notFound");
  expect(asked).toBe(false);
});
