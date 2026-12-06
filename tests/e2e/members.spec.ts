import type { Page } from "@playwright/test";
import {
  addMember,
  apiError,
  cancelAlert,
  confirmAlert,
  createSpace,
  errorToast,
  expectInSpace,
  holdReads,
  memberRow,
  muteEvents,
  openView,
  ownMemberRow,
  railItem,
  roleOption,
  type SpaceSeed,
  signUp,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, type Person } from "./support/keycloak.ts";

// Die Aufrufe an einem einzelnen Mitglied, die Liste der Mitglieder eines Space und die seiner Konversationen.
const MEMBER_PATH = /^\/api\/v1\/spaces\/[^/]+\/members\/[^/]+$/;
const MEMBER_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
const CONVERSATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;

interface Pair {
  anna: Person;
  ben: Person;
  space: SpaceSeed;
  bensPage: Page;
}

/** Anna legt einen Space an, Ben tritt bei; Anna steht danach in der Mitgliederliste, die Ben schon zeigt. */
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

test("Rollen: Zum Admin ernannt, sieht ein Mitglied die Einstellungen", async ({ page, newSession }) => {
  const { anna, ben, bensPage } = await spaceWithMember(page, newSession);

  // Als einfaches Mitglied: keine Einstellungen, keine Einladungen, keine Aktionen an anderen.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-settings")).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-invitations")).toHaveCount(0);
  // Annas Zeile steht fertig da, bevor geprüft wird, was an ihr fehlt.
  await expect(memberRow(bensPage, anna).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
  // Die Adressen anderer sieht ein einfaches Mitglied nicht, die eigene schon.
  await expect(ownMemberRow(bensPage).getByTestId("member-email")).toHaveText(ben.email);
  await expect(memberRow(bensPage, anna).getByTestId("member-email")).toHaveCount(0);
  // Die Ownerin sieht beide.
  await expect(memberRow(page, ben).getByTestId("member-email")).toHaveText(ben.email);

  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "admin");
  // Wer andere befördert, wird nicht gefragt.
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);

  await bensPage.reload();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("space-settings-form")).toBeVisible();
  // Löschen bleibt Ownern vorbehalten, ebenso jede Aktion an einem Owner.
  await expect(bensPage.getByTestId("danger-zone")).toHaveCount(0);
  await openView(bensPage, "members");
  // Als Admin sieht Ben Annas Adresse; daran ist ihre Zeile fertig, und ein Menü hat sie trotzdem nicht.
  await expect(memberRow(bensPage, anna).getByTestId("member-email")).toHaveText(anna.email);
  await expect(ownMemberRow(bensPage).getByTestId("member-menu")).toBeVisible();
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
});

test("die Antwort auf eine Aktion steht sofort in der Liste, auch wenn das Nachladen hängt", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben } = await spaceWithMember(page, newSession);
  const release = await holdReads(page, MEMBER_LIST_PATH);
  // Bens Tab lädt nach jeder Änderung der Mitglieder seine Konversationen verteilt nach. Fällt das in den Augenblick, in dem er
  // deaktiviert ist, aber seine Liste der Spaces noch nicht neu hat, antwortet der Server mit 404.
  guard.allowStatus(404, CONVERSATION_LIST_PATH);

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
  // Mit Bens Zeile ging das Menü, zu dem der Fokus zurückkehren sollte: Er steht am Menü der Zeile, die jetzt dort steht.
  await expect(ownMemberRow(page).getByTestId("member-menu")).toBeFocused();

  await release();
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});

test("der einzige Owner kann sich weder herabstufen noch den Space verlassen", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "members");
  const own = ownMemberRow(page);
  guard.allowStatus(409, MEMBER_PATH);

  // Die Rückfrage ist bestätigt, der Server lehnt ab: Die Meldung nennt den Grund, die Rolle bleibt.
  await own.getByTestId("member-menu").click();
  await roleOption(page, "member").click();
  await confirmAlert(page);
  await expect(errorToast(page, "last_owner")).toBeVisible();
  await expect(page.getByTestId("member-list")).toHaveAttribute("aria-busy", "false");
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");

  // Auch der Server hat nichts geändert. Das Neuladen räumt zugleich die Meldung des ersten Versuchs weg.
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
  // Erst wenn die Seite die Ablehnung verarbeitet hat, zählt, dass sie noch im Space steht.
  await expect(errorToast(page, "last_owner")).toBeVisible();
  await expect(page.getByTestId("member-list")).toHaveAttribute("aria-busy", "false");
  await expectInSpace(page, space);
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");

  await page.reload();
  await expectInSpace(page, space);
  await expect(ownMemberRow(page).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");
});

test("wer die eigene Rolle herabstuft, wird vorher gefragt", async ({ page, newSession }) => {
  const { ben } = await spaceWithMember(page, newSession);
  const own = ownMemberRow(page);
  // Mit einer zweiten Ownerin darf die erste gehen. Das Neuladen räumt die Meldung dazu weg: Die nächste gilt dann
  // der eigenen Rolle.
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

  // „Abbrechen“ ändert nichts und schickt nichts; der Fokus liegt wieder auf dem Menü der Zeile.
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
  // Die eigene Rolle gilt ohne Neuladen in der ganzen Oberfläche: Die Zeile der Ownerin hat für sie kein Menü mehr.
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
  await expect(own.getByTestId("member-menu")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-menu")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
});

test("ein Mitglied verlässt den Space", async ({ page, newSession }) => {
  const { ben, space, bensPage } = await spaceWithMember(page, newSession);
  const own = ownMemberRow(bensPage);
  // Anna war an Bens Menü und hat den Fokus dann abgegeben, wie mit einem Klick ins Leere.
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.keyboard.press("Escape");
  await expect(memberRow(page, ben).getByTestId("member-menu")).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // „Abbrechen“ lässt alles, wie es ist; der Fokus liegt wieder auf dem Menü, aus dem die Rückfrage kam.
  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await cancelAlert(bensPage);
  await expect(own.getByTestId("member-menu")).toBeFocused();
  await expectInSpace(bensPage, space);

  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-space-left")).toBeVisible();
  // Die Startseite steht, der Space ist aus der Leiste verschwunden, und „nicht gefunden“ blitzt nicht auf.
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);
  await expect(bensPage.getByTestId("space-not-found")).toHaveCount(0);
  // Bens Zeile verschwindet bei Anna, ohne dass ihr der Fokus ungefragt an die nächste Zeile springt.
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

test("der Anzeigename gilt nur in diesem Space", async ({ page, newSession }) => {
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
  // Der Dialog kam aus dem Menü der Zeile; dorthin kehrt der Fokus zurück.
  await expect(own.getByTestId("member-menu")).toBeFocused();

  // Andere sehen den Anzeigenamen, das Profil behält den eigentlichen Namen.
  await page.reload();
  await expect(memberRow(page, alias)).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  await bensPage.reload();
  await expect(memberRow(bensPage, alias)).toHaveAttribute("data-self", "true");
  await bensPage.getByTestId("account-menu").click();
  await expect(bensPage.getByTestId("account-name")).toHaveText(ben.name);
  await bensPage.keyboard.press("Escape");

  // Leer gilt wieder der Name aus dem Profil.
  await own.getByTestId("member-menu").click();
  await bensPage.getByTestId("member-rename").click();
  await expect(bensPage.getByTestId("display-name-input")).toHaveValue(alias.name);
  await bensPage.getByTestId("display-name-input").fill("");
  await bensPage.getByTestId("display-name-submit").click();
  await expect(bensPage.getByTestId("display-name-dialog")).toBeHidden();
  await expect(memberRow(bensPage, ben)).toHaveAttribute("data-self", "true");
});

test("ungespeicherte Eingaben im Dialog „Anzeigename“: Schließen fragt nach", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  await openView(page, "members");
  const own = ownMemberRow(page);

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();

  // Ohne Eingabe schließt der Dialog ohne Rückfrage.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  await expect(own.getByTestId("member-menu")).toBeFocused();

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await page.getByTestId("display-name-input").fill("Entwurf");

  // „Abbrechen“ der Rückfrage lässt den Dialog mit der Eingabe stehen.
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();
  await expect(page.getByTestId("display-name-input")).toHaveValue("Entwurf");

  // Bestätigt, schließt er; gespeichert wurde nichts, und der Fokus liegt wieder auf dem Menü der Zeile.
  await page.keyboard.press("Escape");
  await confirmAlert(page);
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expect(own.getByTestId("member-menu")).toBeFocused();
  await expect(memberRow(page, person)).toHaveAttribute("data-self", "true");
  await expect(page.getByTestId("toast-display-name-saved")).toHaveCount(0);
});

test("kann der Dialog „Anzeigename“ nicht gezeichnet werden, bleibt die Seite bedienbar", async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  await createSpace(page);
  await openView(page, "members");
  // Die Liste liefert einen Eintrag, den das Formular nicht verarbeiten kann: Im Vertrag ist der Anzeigename nie null.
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
  // Der Fehler bleibt im Dialog: Er zeigt ihn an, die Liste dahinter steht weiter.
  const dialog = page.getByTestId("display-name-dialog");
  await expect(dialog.getByTestId("error-panel")).toBeVisible();
  await expect(dialog.getByTestId("display-name-input")).toHaveCount(0);
  await expect(page.getByTestId("member-list")).toBeVisible();
  await expect(page.getByTestId("app-shell")).toBeVisible();

  // Schließen geht ohne Rückfrage, und die Zeile ist danach wieder bedienbar.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  await own.getByTestId("member-menu").click();
  await expect(page.getByTestId("member-leave")).toBeVisible();
});

test("ein entferntes Mitglied sieht den Space nach dem Neuladen nicht mehr", async ({ page, newSession }) => {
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
  // Die Startseite führt nicht mehr dorthin.
  await bensPage.getByTestId("space-not-found-home").click();
  await expect(bensPage.getByTestId("start")).toBeVisible();
});

test("scheitert eine Aktion an einem veralteten Stand, zeigt die Liste danach den des Servers", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, bensPage } = await spaceWithMember(page, newSession);
  // Annas Seite hört keine Events: Was Ben gleich tut, erfährt sie erst, wenn sie selbst nachlädt.
  await muteEvents(page);
  await page.reload();
  await expect(memberRow(page, ben)).toBeVisible();

  // Ben geht; Annas Liste weiß davon nichts.
  await ownMemberRow(bensPage).getByTestId("member-menu").click();
  await bensPage.getByTestId("member-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("start")).toBeVisible();
  await expect(memberRow(page, ben)).toBeVisible();

  // Annas Aktion an Bens Zeile scheitert. Die Meldung allein ließe die Zeile stehen; die Liste lädt neu.
  guard.allowStatus(404, MEMBER_PATH);
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.getByTestId("member-deactivate").click();
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expect(memberRow(page, ben)).toHaveCount(0);
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await expect(page.getByTestId("toast-status-changed")).toHaveCount(0);
});

test("ein deaktiviertes Mitglied verliert den Zugang und bekommt ihn mit dem Aktivieren zurück", async ({
  page,
  newSession,
}) => {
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

test("„Erneut versuchen“ lässt den Fokus nicht fallen, auch wenn die Ansicht dafür der Ladeanzeige weicht", async ({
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

  // Scheitert auch der neue Versuch, steht der Fokus wieder an „Erneut versuchen“.
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(region.getByTestId("members-pending")).toBeVisible();
  await expect(region).toBeFocused();
  await expect(retry).toBeFocused({ timeout: 20_000 });

  // Gelingt er, steht der Fokus am ersten bedienbaren Element der Liste.
  failing = false;
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await expect(ownMemberRow(page).getByTestId("member-menu")).toBeFocused();
});
