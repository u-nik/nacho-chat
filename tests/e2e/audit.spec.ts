import type { Page } from "@playwright/test";
import { addMember, createSpace, memberRow, openView, roleOption, spacePath, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

/** Opens the audit log the way an Owner finds it: from the settings of the Space. */
async function openAuditLog(page: Page): Promise<void> {
  await openView(page, "settings");
  await page.getByTestId("space-audit-log-link").click();
  await expect(page.getByTestId("audit-log")).toBeVisible();
}

test("a role change appears in the audit log, which only Owners read", async ({ page, newSession }) => {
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
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  await openAuditLog(page);
  const entries = page.getByTestId("audit-entry");
  const roleChange = entries.and(page.locator('[data-action="member.role_changed"]'));
  // Newest first: the role change, Ben joining, creating the invitation link, creating the Space.
  await expect(entries.first()).toHaveAttribute("data-action", "member.role_changed");
  await expect(roleChange.getByTestId("audit-entry-text")).toHaveText(
    `${anna.name} hat die Rolle von ${ben.name} von „Mitglied“ auf „Admin“ geändert`,
  );
  await expect(entries.last()).toHaveAttribute("data-action", "space.created");

  // A filter narrows the log right away and lives in the address.
  await page.getByTestId("audit-action").selectOption("member.role_changed");
  await expect(page.getByTestId("audit-entries")).toHaveAttribute("data-stale", "false");
  await expect(entries).toHaveCount(1);
  await expect(page).toHaveURL(/action=/);
  await page.getByTestId("audit-reset").click();
  await expect(page.getByTestId("audit-filters")).toHaveAttribute("data-count", "0");
  await expect(entries.last()).toHaveAttribute("data-action", "space.created");

  // The log loads anew when it opens: Ben's way back to member is at the top.
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "member").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await openAuditLog(page);
  await expect(roleChange).toHaveCount(2);
  await expect(entries.first().getByTestId("audit-entry-text")).toHaveText(
    `${anna.name} hat die Rolle von ${ben.name} von „Admin“ auf „Mitglied“ geändert`,
  );

  // Ben is no Owner: no way there in the settings, and the address shows that it is not for him.
  await bensPage.goto(spacePath(space.slug, "audit-log"));
  await expect(bensPage.getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("audit-entries")).toHaveCount(0);
});
