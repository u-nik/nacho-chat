import { readFile } from "node:fs/promises";
import { expectAccessible } from "./support/accessibility.ts";
import { findPlatformSpace, openAdministration, signInAsPlatformAdmin } from "./support/administration.ts";
import { cancelAlert, confirmAlert, countReads, expectInSpace, openView, railItem, signUp } from "./support/app.ts";
import { bodies, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { mailWithLinkTo } from "./support/mailbox.ts";
import { newPerson } from "./support/sign-in.ts";

const APP_ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
const PLATFORM_SPACE_PATH = /^\/api\/v1\/admin\/spaces\/[0-9a-f-]{36}$/;

test("a suspended Space is out of reach for its members until the suspension is lifted", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Vor der Sperre");
  await expect(bodies(bensPage)).toHaveText(["Vor der Sperre"]);

  const admin = await newSession();
  await signInAsPlatformAdmin(admin, guard, 1);
  await openAdministration(admin);
  await (await findPlatformSpace(admin, space)).getByTestId("platform-space-link").click();
  await expect(admin.getByTestId("platform-space-members")).toHaveText("2");

  // Without a reason nothing goes out.
  await admin.getByTestId("suspend-space").click();
  await admin.getByTestId("suspension-submit").click();
  await expect(admin.getByTestId("suspension-reason-error")).toHaveAttribute("data-code", "required");
  await admin.getByTestId("suspension-reason").fill("Werbung an Fremde\nTicket 4711");
  await admin.getByTestId("suspension-submit").click();
  await expect(admin.getByTestId("toast-space-suspended")).toBeVisible();
  await expect(admin.getByTestId("suspension-dialog")).toHaveCount(0);
  await expect(admin.getByTestId("platform-suspension")).toHaveAttribute("data-suspended", "true");
  await expect(admin.getByTestId("platform-space-region").locator(":focus")).toHaveCount(1);

  // Ben sees without reloading that the Space is out of reach, but not why.
  await expect(bensPage.getByTestId("suspended-space")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-suspended", "true");
  await expect(bensPage.getByTestId("space-sidebar")).toHaveCount(0);
  await expect(bensPage.getByTestId("suspended-space-reason")).toHaveCount(0);
  await expect(bensPage.getByTestId("suspended-space-export")).toHaveCount(0);
  await expect(bensPage.getByTestId("suspended-space-delete")).toHaveCount(0);
  // The quick switcher offers nothing of it, and asks the server for nothing.
  await bensPage.keyboard.press("ControlOrMeta+k");
  await bensPage.getByTestId("switcher-input").fill("allgemein");
  await expect(bensPage.getByTestId("switcher-empty")).toHaveAttribute("data-searching", "false");
  await bensPage.keyboard.press("Escape");
  // The start page leads there as well: the Space is the only one Ben is in. A page of his own shows it, so that the
  // other one stays open until the end.
  const bensOther = await bensPage.context().newPage();
  await bensOther.goto("/");
  await expect(bensOther.getByTestId("suspended-space")).toBeVisible();
  // One that opens in a conversation of the Space meanwhile has loaded nothing of it.
  await bensOther.goto(bensPage.url());
  await expect(bensOther.getByTestId("suspended-space")).toBeVisible();
  await bensOther.close();

  // Anna, who owns it, reads the reason and can take the data along.
  await expect(page.getByTestId("suspended-space")).toBeVisible();
  await expect(page.getByTestId("suspended-space-reason")).toHaveText("Werbung an Fremde\nTicket 4711");
  await expectAccessible(page, '[data-testid="suspended-space"]');
  const started = page.waitForEvent("download");
  await page.getByTestId("suspended-space-export").click();
  const file = await (await started).path();
  const exported = JSON.parse(await readFile(file, "utf8")) as { messages: { body: string }[] };
  expect(exported.messages.map((message) => message.body)).toEqual(["Vor der Sperre"]);
  await expect(page.getByTestId("suspended-space-delete")).toBeVisible();

  // The reason can change while the Space stays suspended.
  await admin.getByTestId("change-suspension").click();
  await expect(admin.getByTestId("suspension-reason")).toHaveValue("Werbung an Fremde\nTicket 4711");
  await admin.getByTestId("suspension-reason").fill("Wir warten auf deine Antwort");
  await admin.getByTestId("suspension-submit").click();
  await expect(admin.getByTestId("platform-suspension-reason")).toHaveText("Wir warten auf deine Antwort");
  await expect(page.getByTestId("suspended-space-reason")).toHaveText("Wir warten auf deine Antwort");

  await admin.getByTestId("lift-suspension").click();
  await cancelAlert(admin);
  await expect(admin.getByTestId("platform-suspension")).toHaveAttribute("data-suspended", "true");
  await admin.getByTestId("lift-suspension").click();
  await confirmAlert(admin);
  await expect(admin.getByTestId("platform-suspension")).toHaveAttribute("data-suspended", "false");
  await expect(admin.getByTestId("platform-space-region").locator(":focus")).toHaveCount(1);

  // Both are back without reloading, and what one writes reaches the other again.
  await expectInSpace(page, space);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-suspended", "false");
  await expectInSpace(bensPage, space);
  await sendMessage(page, "Nach der Sperre");
  await expect(bodies(bensPage)).toHaveText(["Vor der Sperre", "Nach der Sperre"]);

  // The Space's own log names the operator, not who it was.
  await openView(page, "settings");
  await page.getByTestId("space-audit-log-link").click();
  const entries = page.getByTestId("audit-entry");
  await expect(
    entries.and(page.locator('[data-action="space.unsuspended"]')).getByTestId("audit-entry-text"),
  ).toHaveText("Der Betreiber dieser Installation hat die Sperre des Space aufgehoben");
  await expect(entries.and(page.locator('[data-action="space.suspended"]')).getByTestId("audit-entry-text")).toHaveText(
    "Der Betreiber dieser Installation hat den Space gesperrt",
  );
});

test("a platform admin looks up an account and a Space, and deletes the Space", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const admin = await newSession();
  await signInAsPlatformAdmin(admin, guard, 2);
  await openAdministration(admin);
  await expect(admin.getByTestId("platform-space-row").first()).toBeVisible();
  await expectAccessible(admin, '[data-testid="administration"]');

  // Whether there is an account, and in how many Spaces: not in which.
  await admin.getByTestId("account-lookup-email").fill("keine Adresse");
  await admin.getByTestId("account-lookup-submit").click();
  await expect(admin.getByTestId("account-lookup-email-error")).toHaveAttribute("data-code", "invalid");
  await admin.getByTestId("account-lookup-email").fill(ben.email.toUpperCase());
  await admin.getByTestId("account-lookup-submit").click();
  const result = admin.getByTestId("account-lookup-result");
  await expect(result).toHaveAttribute("data-exists", "true");
  await expect(admin.getByTestId("account-lookup-spaces")).toHaveText("1");
  await expect(result).not.toContainText(space.name);
  await admin.getByTestId("account-lookup-email").fill(newPerson().email);
  await admin.getByTestId("account-lookup-submit").click();
  await expect(result).toHaveAttribute("data-exists", "false");
  await expect(admin.getByTestId("account-lookup-spaces")).toHaveCount(0);

  // Each look at a Space is recorded: resting on the row and opening dialogs cause none.
  const looks = countReads(admin, PLATFORM_SPACE_PATH);
  const row = await findPlatformSpace(admin, space);
  await row.getByTestId("platform-space-link").hover();
  await expect(row.getByTestId("platform-space-name")).toHaveText(space.name);
  await admin.waitForTimeout(300);
  expect(looks()).toBe(0);
  await row.getByTestId("platform-space-link").click();
  await expect(admin.getByTestId("platform-space")).toBeVisible();
  await expect(admin.getByTestId("platform-space-slug")).toHaveText(space.slug);
  const owners = admin.getByTestId("platform-space-owner");
  await expect(owners).toHaveCount(1);
  await expect(owners).toHaveAttribute("data-email", anna.email);
  await expect(admin.getByTestId("platform-space")).not.toContainText(ben.name);
  await expectAccessible(admin, '[data-testid="platform-space"]');

  await admin.getByTestId("delete-space").click();
  await expect(admin.getByTestId("delete-space-submit")).toBeDisabled();
  await admin.getByTestId("delete-space-confirmation").fill(space.slug);
  await admin.getByTestId("delete-space-submit").click();
  await expect(admin.getByTestId("toast-space-deleted")).toBeVisible();
  await expect(admin.getByTestId("platform-deletion")).toHaveAttribute("data-deleted", "true");
  await expect(admin.getByTestId("delete-space")).toHaveCount(0);
  expect(looks()).toBe(1);

  // The list shows it as deleted, where the search was.
  await admin.goBack();
  await expect(admin.getByTestId("platform-space-search")).toHaveValue(space.slug);
  await expect(row.getByTestId("platform-space-state")).toHaveAttribute("data-state", "deleted");

  // The Space is gone for Ben; Anna is told by email and could restore it.
  await expect(bensPage.getByTestId("space-not-found")).toBeVisible();
  await expect(page.getByTestId("deleted-space")).toBeVisible();
  await expect(page.getByTestId("restore-space")).toBeVisible();
  await mailWithLinkTo(anna.email, `${APP_ORIGIN}/s/${space.slug}`);
});

test("for everybody else the administration does not exist", async ({ page }) => {
  await signUp(page, newPerson());
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-profile")).toBeVisible();
  await expect(page.getByTestId("account-administration")).toHaveCount(0);
  await page.goto("/administration");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect(page.getByTestId("administration")).toHaveCount(0);
});
