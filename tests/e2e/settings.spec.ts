import { addMember, createSpace, expectInSpace, openView, railItem, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

test("Einstellungen eines Space speichern", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");

  const renamed = { ...space, name: `${space.name} neu` };
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-icon").fill("🚀");
  await page.getByTestId("setting-membersMayInvite").click();
  await page.getByTestId("setting-invitationLinksEnabled").click();
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();
  await page.getByTestId("settings-save").click();

  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("settings-unsaved")).toHaveCount(0);
  // Der neue Name steht ohne Neuladen auch in der Seitenleiste.
  await expectInSpace(page, renamed);

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("🚀");
  await expect(page.getByTestId("setting-membersMayInvite")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("setting-invitationLinksEnabled")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("setting-membersMayCreateChannels")).toHaveAttribute("aria-checked", "true");
  // Die Adresse des Space steht fest.
  await expect(page.getByTestId("settings-slug")).toHaveValue(space.slug);

  // Die abgeschalteten Einladungslinks wirken in der Ansicht „Einladungen“.
  await openView(page, "invitations");
  await expect(page.getByTestId("invitation-links-disabled")).toBeVisible();
  await expect(page.getByTestId("invite-link-submit")).toHaveCount(0);
  await expect(page.getByTestId("invite-email")).toBeVisible();
});

test("ein leerer Name steht als Fehler am Feld und wird nicht gespeichert", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");

  await page.getByTestId("settings-name").fill("   ");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-name-error")).toHaveAttribute("data-code", "required");
  await expect(page.getByTestId("toast-settings-saved")).toHaveCount(0);
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
});

test("zwei Tabs: Der zweite überschreibt die Änderung des ersten nicht", async ({ context, page }) => {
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

test("zwei Tabs: „Neuen Stand laden“ verwirft die eigenen Eingaben", async ({ context, page }) => {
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

  await secondTab.getByTestId("settings-name").fill(`${space.name} aus Tab 2`);
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-discard").click();
  await expect(secondTab.getByTestId("settings-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("settings-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed);
});

test("Space löschen und wiederherstellen", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
  // Erst die eingetippte Adresse des Space gibt das Löschen frei.
  await expect(page.getByTestId("delete-space-submit")).toBeDisabled();
  await page.getByTestId("delete-space-confirmation").fill(`${space.slug}-x`);
  await expect(page.getByTestId("delete-space-submit")).toBeDisabled();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await page.getByTestId("delete-space-submit").click();

  // Für die Ownerin bleibt der Space als gelöscht in der Leiste, mit der Frist und dem Weg zurück.
  await expect(page.getByTestId("deleted-space")).toBeVisible();
  await expect(page.getByTestId("deleted-space-purge")).toHaveAttribute("data-purge-at", /^\d{4}-\d{2}-\d{2}T/);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "true");
  await expect(page.getByTestId("space-sidebar")).toHaveCount(0);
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
