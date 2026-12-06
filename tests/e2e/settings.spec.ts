import type { Page } from "@playwright/test";
import {
  addMember,
  apiError,
  cancelAlert,
  confirmAlert,
  createSpace,
  deleteSpace,
  expectInSpace,
  errorToast,
  holdReads,
  invitationRow,
  inviteByEmail,
  memberRow,
  muteEvents,
  openProfile,
  openView,
  railItem,
  roleOption,
  signUp,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// Ein einzelner Space, die Liste der Spaces, das Löschen, die Einladungen und die Channels eines Space.
const SPACE_PATH = /^\/api\/v1\/spaces\/[^/]+$/;
const SPACE_LIST_PATH = /^\/api\/v1\/spaces$/;
// Die Liste der eigenen Konversationen eines Space.
const CONVERSATIONS_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
const DELETION_PATH = /^\/api\/v1\/spaces\/[^/]+\/deletion$/;
const INVITATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations$/;
const CHANNEL_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/channels$/;

interface SpaceList {
  items: { slug: string; settings: Record<string, boolean> }[];
}

/** Die Schalter des Space, wie der Server sie führt, auch die, die das Formular noch nicht zeigt. */
async function settingsAtServer(page: Page, slug: string): Promise<Record<string, boolean>> {
  const list = (await (await page.request.get("/api/v1/spaces")).json()) as SpaceList;
  const settings = list.items.find((space) => space.slug === slug)?.settings;
  expect(settings, `Space ${slug} in der Liste der API`).toBeDefined();
  return settings ?? {};
}

/** Zählt, wie oft die Seite etwas speichern will. */
function countSaves(page: Page): () => number {
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saves += 1;
    }
  });
  return () => saves;
}

/** Die Farbe, zu der der Browser ein Farb-Token der Anwendung im gerade geltenden Schema auflöst. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.color = `var(--${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

test("Einstellungen eines Space speichern", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const before = await settingsAtServer(page, space.slug);

  await expect(page.getByTestId("setting-membersMayInvite")).toBeVisible();
  await expect(page.getByTestId("setting-invitationLinksEnabled")).toBeVisible();
  await expect(page.getByTestId("setting-membersMayCreateChannels")).toBeVisible();
  await expect(page.getByTestId("setting-membersMayMentionChannel")).toBeVisible();

  const renamed = { ...space, name: `${space.name} neu` };
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-icon").fill("🚀");
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("setting-invitationLinksEnabled").click();
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("settings-save").click();

  // Gesendet wird nur, was sich geändert hat: Die Schalter für Channels und für `@channel` bleiben außen vor.
  expect((await sent).postDataJSON()).toEqual({
    name: renamed.name,
    icon: "🚀",
    settings: { membersMayInvite: true, invitationLinksEnabled: false },
  });
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("settings-unsaved")).toHaveCount(0);
  // Der neue Name steht ohne Neuladen auch in der Seitenleiste.
  await expectInSpace(page, renamed);

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("🚀");
  await expect(page.getByTestId("setting-membersMayInvite")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("setting-invitationLinksEnabled")).toHaveAttribute("aria-checked", "false");
  // Die Adresse des Space steht fest.
  await expect(page.getByTestId("settings-slug")).toHaveValue(space.slug);
  // Was unverändert blieb, hat das Speichern am Server nicht angefasst.
  const after = await settingsAtServer(page, space.slug);
  expect(after).toEqual({ ...before, membersMayInvite: true, invitationLinksEnabled: false });
  expect(Object.keys(after)).toEqual(expect.arrayContaining(["membersMayCreateChannels", "membersMayMentionChannel"]));

  // Die abgeschalteten Einladungslinks wirken in der Ansicht „Einladungen“.
  await openView(page, "invitations");
  await expect(page.getByTestId("invitation-links-disabled")).toBeVisible();
  await expect(page.getByTestId("invite-link-submit")).toHaveCount(0);
  await expect(page.getByTestId("invite-email")).toBeVisible();
});

test("dürfen Mitglieder keine Channels mehr anlegen, verschwindet die Schaltfläche bei ihnen sofort", async ({
  page,
  newSession,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, newPerson());
  await addMember(page, bensPage, space);

  // Ohne Zutun dürfen Mitglieder Channels anlegen. Ben hat den Dialog schon offen, als sich das ändert.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await bensPage.getByTestId("create-channel").click();
  await expect(bensPage.getByTestId("create-channel-dialog")).toBeVisible();
  await bensPage.getByTestId("channel-name-input").fill("zu-spaet");

  await openView(page, "settings");
  await expect(page.getByTestId("setting-membersMayCreateChannels")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("setting-membersMayCreateChannels").click();
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("settings-save").click();
  expect((await sent).postDataJSON()).toEqual({ settings: { membersMayCreateChannels: false } });
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // Bei Ben ist die Schaltfläche ohne Neuladen weg; stöbern und Direktnachrichten eröffnen kann er weiter.
  await expect(bensPage.getByTestId("create-channel")).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-channels")).toBeVisible();
  await expect(bensPage.getByTestId("new-direct")).toBeVisible();
  // Was er noch abschickt, lehnt der Server ab; der Dialog sagt es und bleibt bedienbar.
  guard.allowStatus(403, CHANNEL_LIST_PATH);
  await bensPage.getByTestId("create-channel-submit").click();
  await expect(bensPage.getByTestId("create-channel-error")).toHaveAttribute("data-code", "forbidden");
  await expect(bensPage.getByTestId("create-channel-submit")).toBeEnabled();
  await bensPage.keyboard.press("Escape");
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("create-channel-dialog")).toBeHidden();
  // Die Ownerin legt weiter an.
  await expect(page.getByTestId("create-channel")).toBeVisible();

  // Mit dem Recht kommt die Schaltfläche zurück.
  await page.getByTestId("setting-membersMayCreateChannels").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("setting-membersMayCreateChannels")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("space-settings-form")).not.toHaveAttribute("data-unsaved");
  await expect(bensPage.getByTestId("create-channel")).toBeVisible();
});

test("der gespeicherte Name steht sofort in Seitenleiste und Titel, auch wenn das Nachladen hängt", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const release = await holdReads(page, SPACE_LIST_PATH);

  const renamed = { ...space, name: `${space.name} neu` };
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expectInSpace(page, renamed);
  await expect(page).toHaveTitle(`Einstellungen · ${renamed.name} · Nacho`);
  await expect(page.getByTestId("settings-unsaved")).toHaveCount(0);

  await release();
  await expectInSpace(page, renamed);
});

test("ein leerer Name steht erst nach dem Speichern als Fehler am Feld und wird nicht gespeichert", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const saves = countSaves(page);

  await page.getByTestId("settings-name").fill("   ");
  await page.getByTestId("settings-icon").fill("ab");
  // Die Eingaben sind angekommen; solange niemand speichert, mahnen die Felder nicht.
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();
  await expect(page.getByTestId("settings-name-error")).toHaveCount(0);
  await expect(page.getByTestId("settings-icon-error")).toHaveCount(0);

  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-name-error")).toHaveAttribute("data-code", "required");
  await expect(page.getByTestId("settings-icon-error")).toHaveAttribute("data-code", "invalid");
  // Die Fehler stehen da, also ist der Klick verarbeitet: Gesendet wurde nichts, gemeldet auch nicht.
  expect(saves()).toBe(0);
  await expect(page.getByTestId("toast-settings-saved")).toHaveCount(0);
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();

  // Der Entwurf ist nie am Server angekommen. Das Neuladen fragt nach, weil er noch im Formular steht.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(space.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("");
  expect(saves()).toBe(0);
});

test("ungespeicherte Einstellungen: Der Wechsel der Ansicht fragt nach", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const saves = countSaves(page);

  const draft = `${space.name} Entwurf`;
  await page.getByTestId("settings-name").fill(draft);
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();

  // „Abbrechen“ bleibt in der Ansicht, die Eingabe steht noch da.
  await page.getByTestId("nav-members").click();
  await cancelAlert(page);
  await expect(page.getByTestId("settings")).toBeVisible();
  await expect(page.getByTestId("settings-name")).toHaveValue(draft);

  // Bestätigt, geht es weiter; gespeichert wurde nichts.
  await page.getByTestId("nav-members").click();
  await confirmAlert(page);
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  expect(saves()).toBe(0);
  await openView(page, "settings");
  await expect(page.getByTestId("settings-name")).toHaveValue(space.name);
});

test("zwei Tabs: Der zweite überschreibt die Änderung des ersten nicht", async ({ context, page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const secondTab = await context.newPage();
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("space-settings-form")).toBeVisible();

  const renamed = { ...space, name: `${space.name} aus Tab 1` };
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // Der zweite Tab kennt noch den alten Stand und ändert ein anderes Feld.
  guard.allowStatus(412, SPACE_PATH);
  await secondTab.getByTestId("settings-icon").fill("🛰️");
  await secondTab.getByTestId("setting-membersMayInvite").click();
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("toast-settings-saved")).toHaveCount(0);
  // Solange der Konflikt offen ist, lässt sich nicht speichern; die eigenen Eingaben stehen noch da.
  await expect(secondTab.getByTestId("settings-save")).toBeDisabled();
  await expect(secondTab.getByTestId("settings-icon")).toHaveValue("🛰️");

  // „Meine Änderungen übernehmen“ legt sie auf den neueren Stand: Der Name aus Tab 1 bleibt.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(secondTab.getByTestId("settings-icon")).toHaveValue("🛰️");
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("toast-settings-saved")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("🛰️");
  await expect(page.getByTestId("setting-membersMayInvite")).toHaveAttribute("aria-checked", "true");
});

test("zwei Tabs: „Neuen Stand laden“ verwirft die eigenen Eingaben", async ({ context, page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const secondTab = await context.newPage();
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("space-settings-form")).toBeVisible();

  const renamed = `${space.name} aus Tab 1`;
  await page.getByTestId("settings-name").fill(renamed);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  guard.allowStatus(412, SPACE_PATH);
  await secondTab.getByTestId("settings-name").fill(`${space.name} aus Tab 2`);
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-discard").click();
  await expect(secondTab.getByTestId("settings-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("settings-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed);
});

test("Space löschen und wiederherstellen", async ({ page, newSession, guard }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  // Bens Beitritt lässt beide Seiten die Liste der Konversationen nachladen, über eine Sekunde verteilt. Trifft der Abruf auf den eben gelöschten Space, gibt es ihn nicht mehr; die Seite erfährt es im selben Augenblick über ihre Verbindung.
  guard.allowStatus(404, CONVERSATIONS_PATH);

  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
  // Erst die eingetippte Adresse des Space gibt das Löschen frei.
  await expect(page.getByTestId("delete-space-submit")).toBeDisabled();
  await page.getByTestId("delete-space-confirmation").fill(`${space.slug}-x`);
  await expect(page.getByTestId("delete-space-submit")).toBeDisabled();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  const answered = page.waitForResponse((response) => DELETION_PATH.test(new URL(response.url()).pathname));
  await page.getByTestId("delete-space-submit").click();
  // 201, wenn dieser Aufruf gelöscht hat, 200, wenn der Space es schon war: Die Seite nimmt beides als Erfolg.
  expect([200, 201]).toContain((await answered).status());

  // Für die Ownerin bleibt der Space als gelöscht in der Leiste, mit der Frist und dem Weg zurück.
  await expect(page.getByTestId("deleted-space")).toBeVisible();
  await expect(page.getByTestId("toast-space-deleted")).toBeVisible();
  await expect(page.getByTestId("deleted-space-purge")).toHaveAttribute("data-purge-at", /^\d{4}-\d{2}-\d{2}T/);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "true");
  await expect(page.getByTestId("space-sidebar")).toHaveCount(0);
  await expect(page).toHaveTitle(`${space.name} ist gelöscht · Nacho`);
  await page.reload();
  await expect(page.getByTestId("deleted-space")).toBeVisible();

  // Für ein Mitglied ist er weg.
  await bensPage.reload();
  await expect(bensPage.getByTestId("space-not-found")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);

  await page.getByTestId("restore-space").click();
  await expectInSpace(page, space);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "false");
  await expect(page.getByTestId("deleted-space")).toHaveCount(0);

  await bensPage.reload();
  await expectInSpace(bensPage, space);
});

test("fehlt beim Löschen inzwischen das Recht, bleibt die Meldung stehen, auch wenn der Dialog verschwindet", async ({
  page,
  newSession,
  guard,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(page, "members");
  // Annas Seite hört keine Events: Was Ben gleich tut, erfährt sie erst aus der Antwort auf ihren eigenen Versuch.
  await muteEvents(page);
  await page.reload();
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // Anna hat den Dialog schon offen, als Ben sie zur Admin herabstuft.
  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await bensPage.reload();
  await openView(bensPage, "members");
  await memberRow(bensPage, anna).getByTestId("member-menu").click();
  await roleOption(bensPage, "admin").click();
  await expect(bensPage.getByTestId("toast-role-changed")).toBeVisible();

  guard.allowStatus(403, DELETION_PATH);
  await page.getByTestId("delete-space-submit").click();
  // Die Seite lädt Annas Rolle nach: Gefahrenzone und Dialog gibt es für sie nicht mehr. Warum, sagt der Toast.
  await expect(page.getByTestId("danger-zone")).toHaveCount(0);
  await expect(page.getByTestId("delete-space-dialog")).toHaveCount(0);
  await expect(errorToast(page, "forbidden")).toBeVisible();
  await expect(page.getByTestId("space-settings-form")).toBeVisible();
});

test("ist beim Löschen inzwischen die Mitgliedschaft weg, bleibt die Meldung stehen, auch wenn die Ansicht verschwindet", async ({
  page,
  newSession,
  guard,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(page, "members");
  // Annas Seite hört keine Events: Was Ben gleich tut, erfährt sie erst aus der Antwort auf ihren eigenen Versuch.
  await muteEvents(page);
  await page.reload();
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // Anna hat den Dialog schon offen, als Ben sie aus dem Space entfernt.
  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await bensPage.reload();
  await openView(bensPage, "members");
  await memberRow(bensPage, anna).getByTestId("member-menu").click();
  await bensPage.getByTestId("member-remove").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-member-removed")).toBeVisible();

  guard.allowStatus(404, DELETION_PATH);
  await page.getByTestId("delete-space-submit").click();
  // Die Seite lädt Annas Spaces nach: Diesen gibt es für sie nicht mehr. Warum das Löschen scheiterte, sagt der Toast.
  await expect(page.getByTestId("space-not-found")).toBeVisible();
  await expect(page.getByTestId("delete-space-dialog")).toHaveCount(0);
  await expect(errorToast(page, "not_found")).toBeVisible();
  // Gelöscht ist nichts: Ben steht weiter im Space.
  await bensPage.reload();
  await expectInSpace(bensPage, space);
});

// Unten rechts lag der Toast über „Space löschen“ und schluckte den Klick darauf.
test("ein Toast liegt über keiner Schaltfläche am Ende der Seite", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("settings-save").click();
  const toast = page.getByTestId("toast-settings-saved");
  await expect(toast).toBeVisible();

  const remove = page.getByTestId("delete-space");
  await remove.scrollIntoViewIfNeeded();
  const toastBox = await toast.boundingBox();
  const buttonBox = await remove.boundingBox();
  const viewport = page.viewportSize();
  if (toastBox === null || buttonBox === null || viewport === null) {
    throw new Error("Toast, Schaltfläche oder Fenster haben keine Maße");
  }
  // Oben in der Mitte: in der oberen Hälfte des Fensters und über der Schaltfläche am Ende der Seite.
  expect(toastBox.y + toastBox.height).toBeLessThan(viewport.height / 2);
  expect(toastBox.y + toastBox.height).toBeLessThan(buttonBox.y);
  expect(Math.abs(toastBox.x + toastBox.width / 2 - viewport.width / 2)).toBeLessThan(viewport.width / 10);

  // Der Klick kommt an, während der Toast noch steht.
  await remove.click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
});

test("die Antwort 201 auf das Löschen ist ein Erfolg", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  // So antwortet der Server, wenn dieser Aufruf den Space gelöscht hat: 201 mit der Adresse der Löschung.
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers(), location: new URL(route.request().url()).pathname };
      await route.fulfill({ response, status: 201, headers });
    },
  );

  await deleteSpace(page, space);
  await expect(page.getByTestId("toast-space-deleted")).toBeVisible();
  await expect(page.getByTestId("delete-space-error")).toHaveCount(0);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "true");
});

test("nach dem Wiederherstellen gelten Einstellungen und Einladungen des Servers, nicht die aus dem Cache", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const invited = newPerson();
  // Beide Ansichten haben ihren Stand geladen, bevor der Space gelöscht wird.
  await openView(page, "invitations");
  await inviteByEmail(page, invited.email);
  await openView(page, "settings");
  await expect(page.getByTestId("space-settings-form")).toBeVisible();
  await deleteSpace(page, space);
  await page.getByTestId("restore-space").click();
  await expectInSpace(page, space);

  // Löschen und Wiederherstellen haben den Stand des Space geändert. Speichern gelingt trotzdem auf Anhieb:
  // Das Formular arbeitet mit dem neuen Stand, nicht mit dem von vor dem Löschen.
  await openView(page, "settings");
  const renamed = { ...space, name: `${space.name} wieder da` };
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("conflict-notice")).toHaveCount(0);
  await expectInSpace(page, renamed);

  // Die Einladungen fragt die Ansicht neu ab, statt die Liste von vor dem Löschen zu zeigen.
  const asked = page.waitForResponse(
    (response) => response.request().method() === "GET" && INVITATION_LIST_PATH.test(new URL(response.url()).pathname),
  );
  await openView(page, "invitations");
  const list = (await (await asked).json()) as { items: { email?: string | null }[] };
  const stillOpen = list.items.some((invitation) => invitation.email === invited.email);
  await expect(invitationRow(page, invited.email)).toHaveCount(stillOpen ? 1 : 0);
  await expect(page.getByTestId(stillOpen ? "invitation-list" : "invitations-empty")).toBeVisible();
});

test("scheitert das Wiederherstellen an einem veralteten Stand, zeigt die Seite danach den des Servers", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, space);
  // Der zweite Tab hört keine Events: Dass der erste wiederherstellt, erfährt er erst aus seinem eigenen Versuch.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("deleted-space")).toBeVisible();

  await page.getByTestId("restore-space").click();
  await expectInSpace(page, space);

  // Der zweite Tab hält den Space noch für gelöscht. Sein Versuch scheitert; die Liste lädt neu und zeigt den Space.
  guard.allowStatus(404, DELETION_PATH);
  const refused = secondTab.waitForResponse(
    (response) => response.request().method() === "DELETE" && DELETION_PATH.test(new URL(response.url()).pathname),
  );
  await secondTab.getByTestId("restore-space").click();
  expect((await refused).status()).toBe(404);
  await expectInSpace(secondTab, space);
  await expect(secondTab.getByTestId("deleted-space")).toHaveCount(0);
  await expect(railItem(secondTab, space.slug)).toHaveAttribute("data-deleted", "false");
});

test("der Fehler beim Wiederherstellen eines Space steht nicht beim nächsten gelöschten", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, first);
  const second = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, second);

  guard.allowStatus(500, DELETION_PATH);
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(500, "internal")),
  );
  await page.getByTestId("restore-space").click();
  await expect(page.getByTestId("restore-error")).toHaveAttribute("data-code", "internal");
  await expect(page).toHaveTitle(`${second.name} ist gelöscht · Nacho`);

  // Der andere gelöschte Space zeigt seine eigene Ansicht, ohne den Fehler des ersten Versuchs.
  await railItem(page, first.slug).click();
  await expect(page).toHaveTitle(`${first.name} ist gelöscht · Nacho`);
  await expect(page.getByTestId("deleted-space")).toBeVisible();
  await expect(page.getByTestId("restore-space")).toBeEnabled();
  await expect(page.getByTestId("restore-error")).toHaveCount(0);
});

test("wer schon in so vielen Spaces ist, wie ein Account sein darf, erfährt beim Wiederherstellen, was hilft", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, space);

  // Fünfzig Spaces legt kein Test an; die Antwort des Servers an der Grenze prüft sein Integrationstest.
  guard.allowStatus(429, DELETION_PATH);
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(429, "limit_reached")),
  );
  await page.getByTestId("restore-space").click();
  const note = page.getByTestId("restore-error");
  await expect(note).toHaveAttribute("data-code", "limit_reached");
  await expect(note).toContainText("höchstens 50 Spaces");
  await expect(page.getByTestId("restore-space")).toBeEnabled();
});

test("ein Icon, das die Schrift als mehrere Bilder zeichnet, bleibt in seiner Kachel", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  // Gebaut wie ein Emoji aus mehreren Teilen, aber keines, das eine Schrift als ein Bild kennt.
  await page.getByTestId("settings-icon").fill("🌮\u200d🚀\u200d💬\u200d🏡");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  const icon = railItem(page, space.slug).getByTestId("space-icon");
  await expect(icon).toHaveCSS("overflow", "hidden");
  const fits = await icon.evaluate((box) => box.scrollHeight <= box.clientHeight);
  expect(fits, "das Icon bricht in der Kachel um und läuft über die Nachbarn").toBe(true);
});

test("Eingabefelder und ausgeschaltete Schalter heben sich mit ihren Tokens ab, hell wie dunkel", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "settings");
  const controls: string[] = [];

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const control = await tokenColor(page, "control");
    controls.push(control);
    // Der Rahmen eines Feldes ist kräftiger als die Linie zwischen Flächen; den Kontrast rechnet ein Unit-Test nach.
    expect(control).not.toBe(await tokenColor(page, "border"));
    await expect(page.getByTestId("settings-name")).toHaveCSS("border-top-color", control);
    await expect(page.getByTestId("settings-icon")).toHaveCSS("border-top-color", control);
    // Auch das Feld, das sich nur lesen lässt.
    await expect(page.getByTestId("settings-slug")).toHaveCSS("border-top-color", control);
    // Die Spur des ausgeschalteten Schalters trägt die Farbe des Nebentexts, nicht die leise Linie.
    const off = page.getByTestId("setting-membersMayInvite");
    await expect(off).toHaveAttribute("aria-checked", "false");
    await expect(off).toHaveCSS("background-color", await tokenColor(page, "muted"));
  }
  // Das Token hat je Schema einen eigenen Wert.
  expect(controls[0]).not.toBe(controls[1]);

  // Die Auswahl im Profil trägt denselben Rahmen.
  await openProfile(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.getByTestId("profile-locale")).toHaveCSS("border-top-color", await tokenColor(page, "control"));
    await expect(page.getByTestId("profile-name")).toHaveCSS("border-top-color", await tokenColor(page, "control"));
  }
});
