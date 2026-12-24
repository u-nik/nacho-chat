import type { Page } from "@playwright/test";
import {
  addMember,
  confirmAlert,
  conversationUrl,
  createSpace,
  memberRow,
  openView,
  roleOption,
  spacePath,
  signUp,
} from "./support/app.ts";
import { createChannel, messageAt, openMessageMenu, postMessages, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

/** A day in the calendar of the browser, as a date field takes it; the browser runs in the time zone of the tests. */
function day(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, "0")}`;
}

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
  // Not the toast: that of the first change may still be shown.
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");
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

test("the audit log narrows, refreshes and loads more on request, and leads to what it names", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Anna deletes Ben's message and creates a channel.
  await postMessages(bensPage, main, ["Bitte entfernen"]);
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  await expect(messageAt(page, 1)).toHaveAttribute("data-deleted", "true");
  const channel = await createChannel(page, space, "audit-ziel");

  await openAuditLog(page);
  const entries = page.getByTestId("audit-entry");
  const created = entries.and(page.locator(`[data-target-id="${channel.id}"]`));
  await expect(entries.first()).toHaveAttribute("data-target-id", channel.id);

  // Done by: only what Ben did, his joining.
  await page.getByTestId("audit-actor").selectOption({ label: ben.name });
  await expect(page.getByTestId("audit-entries")).toHaveAttribute("data-stale", "false");
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toHaveAttribute("data-action", "member.joined");
  await page.getByTestId("audit-actor").selectOption("");
  // A period from tomorrow on holds nothing yet; one up to today, today included, holds everything. Since yesterday:
  // the test may cross midnight.
  await page.getByTestId("audit-since").fill(day(1));
  await expect(page.getByTestId("audit-empty")).toHaveAttribute("data-filtered", "true");
  await page.getByTestId("audit-since").fill(day(-1));
  await page.getByTestId("audit-until").fill(day(0));
  await expect(page.getByTestId("audit-filters")).toHaveAttribute("data-count", "2");
  await expect(page.getByTestId("audit-entries")).toHaveAttribute("data-stale", "false");
  await expect(created).toHaveCount(1);
  await page.getByTestId("audit-reset").click();
  await expect(page.getByTestId("audit-filters")).toHaveAttribute("data-count", "0");
  // Focus does not fall to the start of the page with the button that reset the filters.
  await expect(page.getByTestId("audit-action")).toBeFocused();

  // The channel opens from its entry; the deleted message cannot, its conversation does.
  await created.getByTestId("audit-entry-link").click();
  await expect(page).toHaveURL(conversationUrl(space.slug, channel.id));
  await page.goBack();
  const deleted = entries.and(page.locator('[data-action="message.deleted"]'));
  await expect(deleted.getByTestId("audit-entry-link")).toHaveAttribute("data-kind", "conversation");
  await deleted.getByTestId("audit-entry-link").click();
  await expect(page).toHaveURL(conversationUrl(space.slug, main.id));
  await page.goBack();

  // No event brings new entries: they appear on "Refresh". With more than a page, the rest comes on request.
  await expect(entries.first()).toHaveAttribute("data-target-id", channel.id);
  let newest = channel;
  for (let n = 1; n <= 50; n++) {
    newest = await createChannel(bensPage, space, `audit-${n}`);
  }
  await expect(entries.first()).toHaveAttribute("data-target-id", channel.id);
  await page.getByTestId("audit-refresh").click();
  await expect(entries.first()).toHaveAttribute("data-target-id", newest.id);
  await expect(page.getByTestId("audit-entries")).toHaveAttribute("data-complete", "false");
  await expect(entries).toHaveCount(50);
  await page.getByTestId("audit-more").click();
  await expect(page.getByTestId("audit-entries")).toHaveAttribute("data-complete", "true");
  await expect(entries.last()).toHaveAttribute("data-action", "space.created");
});
