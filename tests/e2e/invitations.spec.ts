import type { Page } from "@playwright/test";
import {
  acceptInvitation,
  addMember,
  answerName,
  apiError,
  cancelAlert,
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
  memberRow,
  muteEvents,
  openView,
  railItem,
  signUp,
  spacePath,
  submitInvitationLink,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { completeRegistration, newPerson } from "./support/keycloak.ts";

// Die Einladungen eines Space, das erneute Senden, die Vorschau hinter einem Link und ihre Annahme.
const SPACE_PATH = /^\/api\/v1\/spaces\/[^/]+$/;
const INVITATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations$/;
const INVITATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations\/[^/]+$/;
const DELIVERY_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations\/[^/]+\/deliveries$/;
const PREVIEW_PATH = /^\/api\/v1\/invitations\/[^/]+$/;
const ACCEPTANCE_PATH = /^\/api\/v1\/invitations\/[^/]+\/acceptance$/;
const ACCOUNT_INVITATIONS_PATH = "/api/v1/account/invitations";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Sammelt die Referenzen der Fehlerantworten auf Aufrufe, deren Pfad passt. */
function collectRequestIds(page: Page, path: RegExp): () => Promise<string[]> {
  const answers: Promise<{ requestId: string }>[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400 && path.test(new URL(response.url()).pathname)) {
      answers.push(response.json() as Promise<{ requestId: string }>);
    }
  });
  return async () => (await Promise.all(answers)).map((answer) => answer.requestId);
}

test("Einladung per E-Mail: Die eingeladene Person tritt über den Link bei", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  const link = await inviteByEmail(page, ben.email);
  // Die Einladung ist gespeichert, nicht nur angezeigt.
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
  // Die Liste ist geladen und leer; erst damit zählt, dass Bens Zeile fehlt.
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
  await expect(invitationRow(page, ben.email)).toHaveCount(0);

  // Derselbe Link führt Ben weiter in den Space, statt einen Fehler zu zeigen.
  await bensPage.goto(link);
  await expectInSpace(bensPage, space);
});

test("Einladung per E-Mail an jemanden ohne Account: Die Registrierung führt zur Einladung zurück", async ({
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

  // Ben kennt Nacho nicht: Der Link führt ihn zur Registrierung, danach zur Frage nach dem Namen, dann zur Einladung.
  // Seine Adresse steht dort schon, weil die Einladung an sie ging.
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

test("eine ungültige Adresse steht erst nach dem Absenden als Fehler am Feld", async ({ page }) => {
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

  // Was der Server annimmt, lehnt der Client nicht vorher ab: Sonderzeichen vor dem @ sind erlaubt.
  const address = `o'neil+e2e-${Date.now().toString(36)}@example.com`;
  await page.getByTestId("invite-email").fill(address);
  await page.getByTestId("invite-email-submit").click();
  await expect(invitationRow(page, address)).toBeVisible();
  await expect(page.getByTestId("invite-email-error")).toHaveCount(0);
  expect(sent).toBe(1);
});

test("„Erneut senden“ schickt die Einladung noch einmal", async ({ page, newSession }) => {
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
  // Es bleibt eine Einladung, und sie ist weiter bedienbar.
  await expect(page.getByTestId("invitation-row")).toHaveCount(1);
  await expect(row.getByTestId("invitation-resend")).toBeEnabled();

  // Im Postfach liegen zwei E-Mails; der Link aus der jüngeren führt in den Space.
  const [latest] = await invitationLinksTo(ben.email, 2);
  expect(latest).toBeDefined();
  await acceptInvitation(bensPage, latest ?? "", space);

  await page.reload();
  await expect(page.getByTestId("invitations-empty")).toBeVisible();
});

test("die Grenze für Einladungen nennt beim Einladen und beim erneuten Senden die Zahl und den Zeitraum", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  const invited = newPerson();
  await inviteByEmail(page, invited.email);
  // Ab hier antwortet der Server, als wären heute schon 200 Einladungen verschickt.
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
  // Die Adresse bleibt stehen, eingeladen ist niemand.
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

test("nach dem Zurückziehen steht der Fokus am „Zurückziehen“ der nächsten Einladung, nach der letzten an der Liste", async ({
  page,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  const invited = newPerson();
  await inviteByEmail(page, invited.email);
  await createInvitationLink(page);
  await expect(page.getByTestId("invitation-row")).toHaveCount(2);

  // Über die Tastatur: Die Rückfrage gibt den Fokus an die Schaltfläche zurück, deren Zeile dann verschwindet.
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

test("neue und zurückgezogene Einladungen stehen sofort in der Liste, auch wenn das Nachladen hängt", async ({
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

test("eine Einladung an eine andere Adresse lässt sich nicht annehmen", async ({ page, newSession, guard }) => {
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

  // Die Seite nennt die Adresse, mit der Carla angemeldet ist, und bietet das Abmelden an; vom Space zeigt sie nichts.
  await expect(carlasPage.getByTestId("invitation-problem-kind")).toHaveAttribute("data-kind", "notForYou");
  await expect(carlasPage.getByTestId("invitation-problem")).toContainText(carla.email);
  await expect(carlasPage.getByTestId("invitation-accept")).toHaveCount(0);
  await expect(railItem(carlasPage, space.slug)).toHaveCount(0);
  // Die Referenz der Ablehnung steht dabei, für die Nachfrage beim Support.
  const reference = await carlasPage.getByTestId("invitation-problem-reference").getAttribute("data-request-id");
  expect(await requestIds()).toContain(reference);
  await expect(carlasPage.getByTestId("invitation-problem-reference")).toContainText(reference ?? "");

  guard.allowSignedOut();
  await carlasPage.getByTestId("invitation-problem").getByTestId("sign-out").click();
  await expect(carlasPage.getByTestId("signed-out")).toBeVisible();

  // Die Einladung ist dadurch nicht verbraucht.
  await page.reload();
  await expect(invitationRow(page, invited.email)).toBeVisible();
  await openView(page, "members");
  await expect(page.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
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
  const button = bensPage.getByTestId("account-invitations-button");
  await expect(button).toHaveAttribute("data-state", "loaded");
  await expect(button).toHaveAttribute("data-count", "0");

  await openView(page, "invitations");
  await inviteByEmail(page, ben.email);

  // Ohne neues Echtzeit-Event in M1 sieht Ben die Einladung nach dem Neuladen: auf der Startseite und am Zähler.
  await bensPage.reload();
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

test("lassen sich die offenen Einladungen nicht laden, zeigt der Zähler einen Fehler statt null", async ({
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

  // Der Client versucht es bei diesem Fehler mehrmals; so lange ist der Stand „lädt“, nicht „keine“.
  const button = page.getByTestId("account-invitations-button");
  await expect(button).toHaveAttribute("data-state", "error", { timeout: 20_000 });
  await expect(button).not.toHaveAttribute("data-count");

  // Der Dialog nennt den Fehler mit seiner Referenz; nach einem neuen Versuch stimmt auch der Zähler wieder.
  await button.click();
  const dialog = page.getByTestId("account-invitations-dialog");
  await expect(dialog.getByTestId("error-panel")).toContainText("e2e-internal");
  await page.unroute(`**${ACCOUNT_INVITATIONS_PATH}*`);
  await dialog.getByTestId("error-panel").getByRole("button").click();
  await expect(dialog.getByTestId("account-invitations-empty")).toBeVisible();
  await expect(button).toHaveAttribute("data-state", "loaded");
  await expect(button).toHaveAttribute("data-count", "0");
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
  await expect(linkRow(page)).toHaveCount(1);
  await expect(page.getByTestId("created-link-url")).toHaveCount(0);

  await acceptInvitation(bensPage, link, space);

  await openView(page, "members");
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();
});

test("Einladungslink mit Gültigkeit und Obergrenze: kopieren, verwenden, zählen", async ({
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

  // Unlesbares ist ein Fehler am Feld, aber erst nach dem Absenden.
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

  // Die Liste führt den Link mit seiner Frist und seiner Obergrenze, noch unbenutzt.
  const row = linkRow(page);
  await expect(row).toHaveAttribute("data-max-uses", "2");
  await expect(row).toHaveAttribute("data-uses", "0");
  const expiresAt = Date.parse((await row.getAttribute("data-expires-at")) ?? "");
  // Eine Minute Spielraum für die Uhren von Test und Server.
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

test("ein eben erzeugter Link wird nicht überschrieben und geht nicht unbemerkt verloren", async ({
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

  // Solange der Link weder kopiert noch bestätigt ist, lässt sich kein zweiter erzeugen; die Seite sagt, warum.
  await expect(page.getByTestId("invite-link-submit")).toBeDisabled();
  await expect(page.getByTestId("invite-link-pending")).toBeVisible();
  await expect(page.getByTestId("created-link-body")).toHaveAttribute("data-unsaved", "");

  // Die Ansicht zu verlassen, fragt nach. „Bleiben“ lässt den Link stehen.
  await page.getByTestId("nav-members").click();
  await cancelAlert(page);
  await expect(page.getByTestId("invitations")).toBeVisible();
  await expect(page.getByTestId("created-link-url")).toHaveValue(first);

  // Kopiert ist der Link gesichert: Er bleibt sichtbar, und der nächste darf entstehen.
  await page.getByTestId("created-link-copy").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  await expect(page.getByTestId("created-link-url")).toHaveValue(first);
  await expect(page.getByTestId("invite-link-pending")).toHaveCount(0);
  await expect(page.getByTestId("created-link-body")).not.toHaveAttribute("data-unsaved");
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();

  // Der erste Link steht noch da, bis die Antwort den zweiten bringt.
  await page.getByTestId("invite-link-submit").click();
  await expect(page.getByTestId("created-link-url")).not.toHaveValue(first);
  await expect(linkRow(page)).toHaveCount(2);
  await expect(page.getByTestId("invite-link-submit")).toBeDisabled();

  // „Fertig“ bestätigt den Link ebenfalls; danach führt der Wechsel der Ansicht ohne Rückfrage weiter.
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
  await page.getByTestId("nav-members").click();
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("ein eben erzeugter Link verschwindet, sobald seine Einladung zurückgezogen ist", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);
  await expect(page.getByTestId("invite-link-submit")).toBeDisabled();

  await linkRow(page).getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-invitation-revoked")).toBeVisible();
  // Es gibt nichts mehr zu sichern: kein toter Link zum Kopieren, keine Sperre und keine Rückfrage beim Verlassen.
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
  await page.getByTestId("nav-members").click();
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("ein eben erzeugter Link verschwindet auch, wenn ein anderer Tab seine Einladung schon zurückgezogen hat", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);

  const secondTab = await context.newPage();
  await secondTab.goto(spacePath(space.slug, "invitations"));
  await linkRow(secondTab).getByTestId("invitation-revoke").click();
  await confirmAlert(secondTab);
  await expect(secondTab.getByTestId("toast-invitation-revoked")).toBeVisible();

  // Der erste Tab findet die Einladung nicht mehr vor: Die Zeile verschwindet, und mit ihr der Link, den es nicht mehr gibt.
  guard.allowStatus(404, INVITATION_PATH);
  await linkRow(page).getByTestId("invitation-revoke").click();
  await confirmAlert(page);
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expect(linkRow(page)).toHaveCount(0);
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();
});

test("wer die Ansicht verlässt, während der Link noch erzeugt wird, wird vorher gefragt", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");

  // Die Antwort mit dem Link steht noch aus; nur sie nennt seine Adresse.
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
  await page.getByTestId("nav-members").click();
  await cancelAlert(page);
  await expect(page.getByTestId("invitations")).toBeVisible();

  answer();
  await expect(page.getByTestId("created-link")).toBeVisible();
  await expect(linkRow(page)).toHaveCount(1);
});

test("sind Einladungslinks inzwischen abgeschaltet, zeigt die Seite das nach dem gescheiterten Versuch", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  // Der erste Tab hört keine Events: Was der zweite ändert, erfährt er erst aus der Antwort auf seinen eigenen Versuch.
  await muteEvents(page);
  await page.reload();
  await openView(page, "invitations");
  await expect(page.getByTestId("invite-link-submit")).toBeEnabled();

  // Ein zweiter Tab schaltet die Links ab; der erste weiß davon nichts.
  const secondTab = await context.newPage();
  await secondTab.goto(spacePath(space.slug, "settings"));
  await secondTab.getByTestId("setting-invitationLinksEnabled").click();
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("toast-settings-saved")).toBeVisible();

  guard.allowStatus(403, INVITATION_LIST_PATH);
  await page.getByTestId("invite-link-submit").click();
  // Nach der Ablehnung lädt die Seite den Stand des Space: Statt des Formulars steht der Hinweis mit dem Weg in die Einstellungen.
  await expect(page.getByTestId("invitation-links-disabled")).toBeVisible();
  await expect(page.getByTestId("invite-link-submit")).toHaveCount(0);
  await expect(page.getByTestId("created-link")).toHaveCount(0);
  await expect(linkRow(page)).toHaveCount(0);
});

test("lässt sich die Vorschau einer Einladung nicht laden, trägt das Fenster den Titel des Fehlers", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  await expect(page).toHaveTitle(`Einladungen · ${space.name} · Nacho`);

  // Ein Fehler, den die Seite nicht als Zustand der Einladung kennt und nicht von selbst wiederholt.
  guard.allowStatus(403, PREVIEW_PATH);
  await page.route(
    (url) => PREVIEW_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(403, "forbidden")),
  );
  await page.goto(link);
  await expect(page.getByTestId("error-panel")).toHaveAttribute("data-code", "forbidden");
  await expect(page).toHaveTitle(/^(?!Einladungen).+ · Nacho$/);
});

test("wer die Ansicht mit einem unkopierten Link trotzdem verlässt, hat das bestätigt", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "invitations");
  await submitInvitationLink(page);

  await page.getByTestId("nav-members").click();
  await confirmAlert(page);
  await expect(page.getByTestId("members")).toBeVisible();
  // Der Link ist weg, die Einladung dahinter steht weiter in der Liste und lässt sich zurückziehen.
  await openView(page, "invitations");
  await expect(linkRow(page)).toHaveCount(1);
  await expect(page.getByTestId("created-link")).toHaveCount(0);
});

test("ein neuer Build lädt die Seite nicht neu, solange ein unkopierter Link dasteht", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  // Mit der Uhr des Tests laufen die Abfrage des Builds und die Wiederholung der Prüfung auf Zuruf.
  await page.clock.install();
  await page.reload();
  await expectShell(page, person);
  await openView(page, "invitations");
  const link = await submitInvitationLink(page);
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });

  // Der Server meldet einen neueren Build. Die Seite fragt alle fünf Minuten nach; die Uhr springt dorthin, die
  // Antwort selbst braucht echte Zeit.
  await page.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = page.waitForResponse("**/api/version");
  await page.clock.fastForward("05:00");
  await answered;
  // Sie prüft sofort und dann jede Minute erneut, ob gerade jemand arbeitet: Der unkopierte Link zählt dazu.
  await page.clock.fastForward("01:00");
  await page.clock.fastForward("01:00");
  await expect(page.getByTestId("created-link-url")).toHaveValue(link);
  expect(loads).toBe(0);

  // Gegenprobe: Ist der Link bestätigt, lädt die Seite mit der nächsten Prüfung neu.
  await page.getByTestId("created-link-done").click();
  await expect(page.getByTestId("created-link")).toBeHidden();
  const reloaded = page.waitForEvent("load");
  await page.clock.fastForward("01:00");
  await reloaded;
  await expectShell(page, person);
  await expect(page.getByTestId("invitations")).toBeVisible();
  await expect(page.getByTestId("created-link")).toHaveCount(0);
});

test("ein zurückgezogener Einladungslink ist erledigt", async ({ page, newSession, guard }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);

  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  const row = linkRow(page);

  // „Abbrechen“ lässt die Einladung stehen; der Fokus liegt wieder auf der Schaltfläche, die gefragt hat.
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
  // Die Referenz der Ablehnung steht dabei.
  const reference = await bensPage.getByTestId("invitation-problem-reference").getAttribute("data-request-id");
  expect(await requestIds()).toContain(reference);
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
  // Ohne Antwort der API gibt es keine Referenz.
  await expect(page.getByTestId("invitation-problem-reference")).toHaveCount(0);
  await expect(page).toHaveTitle("Einladung nicht gefunden · Nacho");
});

test("fehlt dem Account der Name, sagt die Annahme einer Einladung genau das", async ({ page, newSession, guard }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  await inviteByEmail(page, ben.email);

  // So antwortet der Server, wenn der Name inzwischen fehlt: 409 mit dem Code `name_required`.
  guard.allowStatus(409, ACCEPTANCE_PATH);
  guard.allowStatus(409, /^\/api\/v1\/account\/invitations\/[^/]+\/acceptance$/);
  const refuse = async (target: Page) => {
    await target.route("**/acceptance", (route) => route.fulfill(apiError(409, "name_required")));
  };
  await refuse(bensPage);

  // Über den Link.
  await bensPage.goto(link);
  await expect(bensPage.getByTestId("invitation")).toBeVisible();
  await bensPage.getByTestId("invitation-accept").click();
  const panel = bensPage.getByTestId("invitation-accept-error").getByTestId("error-panel");
  await expect(panel).toHaveAttribute("data-code", "name_required");
  await expect(panel).toContainText("Namen");
  await expect(panel).toContainText("e2e-name_required");
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);

  // Über die offenen Einladungen in der Space-Leiste.
  await bensPage.getByTestId("account-invitations-button").click();
  const dialog = bensPage.getByTestId("account-invitations-dialog");
  await dialog.getByTestId("account-invitation-accept").click();
  const note = dialog.getByTestId("account-invitation-error");
  await expect(note).toHaveAttribute("data-code", "name_required");
  await expect(note).toContainText("Namen");
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
});

test("„Kein Zugriff“: Ein Mitglied lädt erst ein, wenn der Space es erlaubt", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  const carla = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  // Die Navigation bietet Ben die Ansichten nicht an; ihre Adressen zeigen den Rahmen und den Hinweis, sonst nichts.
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

  // Anna erlaubt Mitgliedern das Einladen.
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // Ben sieht die Ansicht nach dem Neuladen und lädt Carla ein; die Einstellungen bleiben ihm verschlossen.
  await bensPage.reload();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("settings").getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("nav-settings")).toHaveCount(0);
  await openView(bensPage, "invitations");
  const link = await inviteByEmail(bensPage, carla.email);

  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await acceptInvitation(carlasPage, link, space);
  await expect(carlasPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
});

test("fehlt beim erneuten Senden inzwischen das Recht einzuladen, zeigt die Seite das nach dem gescheiterten Versuch", async ({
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
  // Bens Seite hört keine Events: Dass er nicht mehr einladen darf, erfährt er erst aus seinem eigenen Versuch.
  await muteEvents(bensPage);
  await bensPage.reload();
  await openView(bensPage, "invitations");
  await inviteByEmail(bensPage, carla.email);

  // Die Einladung steht in Bens Liste, als der Space Mitgliedern das Einladen wieder nimmt.
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && SPACE_PATH.test(new URL(response.url()).pathname),
  );
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  expect((await saved).status()).toBe(200);

  guard.allowStatus(403, DELIVERY_PATH);
  guard.allowStatus(403, INVITATION_LIST_PATH);
  await invitationRow(bensPage, carla.email).getByTestId("invitation-resend").click();
  // Der Toast nennt den Grund; die Seite lädt Bens Rechte nach und bietet die Ansicht nicht länger an.
  await expect(errorToast(bensPage, "forbidden")).toBeVisible();
  await expect(bensPage.getByTestId("invitations").getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("invite-email")).toHaveCount(0);
  await expect(bensPage.getByTestId("invitation-row")).toHaveCount(0);
});
