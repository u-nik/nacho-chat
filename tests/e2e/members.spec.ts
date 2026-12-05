import {
  addMember,
  confirmAlert,
  createSpace,
  expectInSpace,
  memberRow,
  openView,
  ownMemberRow,
  railItem,
  signUp,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

test("Rollen: Zum Admin ernannt, sieht ein Mitglied die Einstellungen", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  // Als einfaches Mitglied: keine Einstellungen, keine Einladungen, keine Aktionen an anderen.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("nav-settings")).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-invitations")).toHaveCount(0);
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
  // Die Adressen anderer sieht ein einfaches Mitglied nicht.
  await expect(memberRow(bensPage, anna).getByTestId("member-email")).toHaveCount(0);

  await openView(page, "members");
  await page.reload();
  await memberRow(page, ben).getByTestId("member-menu").click();
  await page.locator('[data-testid="member-role-option"][data-role="admin"]').click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "admin");

  await bensPage.reload();
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "admin");
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("space-settings-form")).toBeVisible();
  // Löschen bleibt Ownern vorbehalten, ebenso jede Aktion an einem Owner.
  await expect(bensPage.getByTestId("danger-zone")).toHaveCount(0);
  await openView(bensPage, "members");
  await expect(memberRow(bensPage, anna).getByTestId("member-menu")).toHaveCount(0);
});

test("der einzige Owner kann sich weder herabstufen noch den Space verlassen", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const own = ownMemberRow(page);

  await own.getByTestId("member-menu").click();
  await page.locator('[data-testid="member-role-option"][data-role="member"]').click();
  await expect(page.getByTestId("toast-error-last_owner")).toBeVisible();
  await expect(own.getByTestId("member-role")).toHaveAttribute("data-role", "owner");

  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-leave").click();
  const refused = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && response.url().includes("/members/"),
  );
  await confirmAlert(page);
  expect(((await (await refused).json()) as { code: string }).code).toBe("last_owner");
  await expectInSpace(page, space);

  // Auch der Server hat nichts geändert.
  await page.reload();
  await expect(ownMemberRow(page).getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");
});

test("ein entferntes Mitglied sieht den Space nach dem Neuladen nicht mehr", async ({ page, newSession }) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  await openView(page, "members");
  await page.reload();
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

test("ein deaktiviertes Mitglied verliert den Zugang und bekommt ihn mit dem Aktivieren zurück", async ({
  page,
  newSession,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  await openView(page, "members");
  await page.reload();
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
  await bensPage.reload();
  await expectInSpace(bensPage, space);
});
