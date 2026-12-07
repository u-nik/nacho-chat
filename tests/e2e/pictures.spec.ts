import type { Page } from "@playwright/test";
import { cancelAlert, confirmAlert, memberRow, openProfile, openView, railItem, signUp } from "./support/app.ts";
import { expectConversation, messageAt, openConversation, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expectImageLoaded, pngFile, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// Wo ein Bild hingeht: der Avatar des Accounts und das Icon eines Space.
const PICTURE_PATH = /^\/api\/v1\/(account\/avatar|spaces\/[^/]+\/icon)$/;

/** Zählt, wie oft die Seite von nun an liest, was unter diesem Pfad liegt. */
function countReads(page: Page, path: RegExp): () => number {
  let reads = 0;
  page.on("request", (request) => {
    if (request.method() === "GET" && path.test(new URL(request.url()).pathname)) {
      reads += 1;
    }
  });
  return () => reads;
}

/** Zählt, wie oft die Seite ein Bild zum Server schickt. */
function countUploads(page: Page): () => number {
  let uploads = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT" && PICTURE_PATH.test(new URL(request.url()).pathname)) {
      uploads += 1;
    }
  });
  return () => uploads;
}

test("ein Bild im Profil steht neben dem eigenen Namen, bei anderen nach dem nächsten Laden, und lässt sich entfernen", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Hallo Ben");
  await expect(messageAt(bensPage, 1).getByTestId("avatar")).not.toHaveAttribute("data-picture");

  await openProfile(page);
  const field = page.getByTestId("profile-picture");
  await expect(field).not.toHaveAttribute("data-picture");
  // Was keine Person mit Bild zeigt, lädt dafür nicht neu: weder der Account, den die Antwort schon bringt, noch die Spaces.
  const unrelated = countReads(page, /^\/api\/v1\/(account|spaces)$/);
  // Ein Querformat: Der Browser schneidet die Mitte quadratisch aus.
  await page.getByTestId("profile-picture-input").setInputFiles(pngFile("anna.png", 640, 360));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await expect(field).toHaveAttribute("data-picture", "");
  await expectImageLoaded(field.getByTestId("avatar"));
  // Auch am Konto-Menü der Space-Leiste.
  await expectImageLoaded(page.getByTestId("account-menu").getByTestId("avatar"));
  expect(unrelated()).toBe(0);

  // Im Verlauf steht es sofort an der eigenen Nachricht.
  await railItem(page, space.slug).click();
  await openConversation(page, main.name);
  await expectImageLoaded(messageAt(page, 1).getByTestId("avatar"));

  // Ein neues Bild schickt kein Event: Ben sieht es, sobald er neu lädt, im Verlauf und unter den Mitgliedern.
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await expectImageLoaded(messageAt(bensPage, 1).getByTestId("avatar"));
  await openView(bensPage, "members");
  await expectImageLoaded(memberRow(bensPage, anna).getByTestId("avatar"));

  // Entfernt wird erst nach einer Rückfrage; „Abbrechen“ lässt das Bild stehen.
  await openProfile(page);
  await page.getByTestId("profile-picture-remove").click();
  await cancelAlert(page);
  await expect(page.getByTestId("profile-picture-remove")).toBeFocused();
  await expect(field).toHaveAttribute("data-picture", "");
  await expect(page.getByTestId("toast-picture-removed")).toHaveCount(0);
  await page.getByTestId("profile-picture-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-picture-removed")).toBeVisible();
  await expect(field).not.toHaveAttribute("data-picture");
  await expect(page.getByTestId("profile-picture-remove")).toHaveCount(0);
  // Mit dem Bild ging die Schaltfläche, an die der Dialog den Fokus zurückgab: Er steht jetzt an der Wahl eines neuen.
  await expect(page.getByTestId("profile-picture-choose")).toBeFocused();

  await bensPage.reload();
  await expect(memberRow(bensPage, anna)).toBeVisible();
  await expect(memberRow(bensPage, anna).getByTestId("avatar")).not.toHaveAttribute("data-picture");
});

test("ein Bild als Icon des Space sehen alle Mitglieder sofort; ein offenes Formular der Einstellungen bleibt gültig", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const bensIcon = railItem(bensPage, space.slug).getByTestId("space-icon");
  await expect(bensIcon).not.toHaveAttribute("data-picture");

  await openView(page, "settings");
  // Eine Eingabe, die noch nicht gespeichert ist.
  const renamed = `${space.name} neu`;
  await page.getByTestId("settings-name").fill(renamed);
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();

  await page.getByTestId("settings-picture-input").setInputFiles(pngFile("icon.png", 300, 300));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await expect(page.getByTestId("settings-picture")).toHaveAttribute("data-picture", "");
  await expectImageLoaded(railItem(page, space.slug).getByTestId("space-icon"));
  await expectImageLoaded(bensIcon);

  // Das Bild ändert den Stand nicht, auf dem die Eingaben beruhen: Speichern geht ohne Konflikt.
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(bensPage.getByTestId("space-name")).toHaveText(renamed);

  // Das Icon verschwindet bei allen: Die Rückfrage sagt es vorher.
  await page.getByTestId("settings-picture-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("Alle Mitglieder");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-picture-removed")).toBeVisible();
  await expect(page.getByTestId("settings-picture")).not.toHaveAttribute("data-picture");
  await expect(page.getByTestId("settings-picture-choose")).toBeFocused();
  await expect(bensIcon).not.toHaveAttribute("data-picture");
});

test("eine Datei, die kein Bild ist, meldet das Feld, ohne sie zu schicken", async ({ page }) => {
  await signUp(page, newPerson());
  await openProfile(page);
  const uploads = countUploads(page);

  await page.getByTestId("profile-picture-input").setInputFiles(textFile("notiz.txt", "kein Bild"));
  await expect(page.getByTestId("profile-picture-error")).toHaveAttribute("data-code", "unreadable");
  expect(uploads()).toBe(0);

  // Ein Bild danach geht, und die Meldung verschwindet.
  await page.getByTestId("profile-picture-input").setInputFiles(pngFile("ich.png", 64, 64));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await expect(page.getByTestId("profile-picture-error")).toHaveCount(0);
  expect(uploads()).toBe(1);
});
