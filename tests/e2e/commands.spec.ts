import { confirmAlert, openSpaceMenu, openView } from "./support/app.ts";
import { bodyAt, messageAt, spaceWithTwo } from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { suggestion } from "./support/interaction.ts";

// Answers of the local cluster's page server (dev/manifests/pages.yaml), the one host inside the cluster that the
// guard lets api call (outbound.internalHosts in dev/values.local.yaml): one only the caller sees, one posted.
const PAGES = "http://nacho-pages.nacho.svc.cluster.local/command";

test("a custom command calls its system and answers as its bot, privately or in the channel", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  // Ben is a member: custom commands, like bots, are managed by owners and admins.
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-integrations")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  await openView(page, "integrations");
  await expect(page.getByTestId("commands-empty")).toBeVisible();
  await page.getByTestId("command-create").click();
  const dialog = page.getByTestId("create-command-dialog");
  // A built-in name is the server's to refuse; the form already refuses what no name may look like.
  await dialog.getByTestId("command-name-input").fill("Status!");
  await dialog.getByTestId("command-url-input").fill(`${PAGES}/reply`);
  await dialog.getByTestId("command-bot-name-input").fill("Statusbot");
  await dialog.getByTestId("command-form-submit").click();
  await expect(dialog.getByTestId("command-name-input-error")).toHaveAttribute("data-code", "invalid");
  await dialog.getByTestId("command-name-input").fill("Status");
  await dialog.getByTestId("command-usage-input").fill("[dienst]");
  await dialog.getByTestId("command-description-input").fill("Fragt den Stand eines Dienstes ab");
  await expect(dialog.getByTestId("command-preview")).toHaveText("/status [dienst]");
  await dialog.getByTestId("command-form-submit").click();

  // The secret is shown once; closing before it is copied or confirmed asks first.
  const secret = await dialog.getByTestId("created-command-secret").inputValue();
  expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await dialog.getByTestId("created-command-done").click();
  await expect(dialog).toBeHidden();
  const row = page.locator('[data-testid="command-row"][data-name="status"]');
  await expect(row.getByTestId("command-usage")).toHaveText("/status [dienst]");
  await expect(row.getByTestId("command-state")).toBeVisible();
  await expect(row).not.toHaveAttribute("data-pause");
  // Its bot is a bot of the space like any other.
  await expect(page.locator('[data-testid="bot-card"][data-name="Statusbot"]')).toBeVisible();

  // Ben finds it among the commands, with the bot it answers as, and runs it: only he sees the answer.
  const input = bensPage.getByTestId("composer-input");
  await expect(async () => {
    await input.fill("");
    await input.pressSequentially("/sta");
    await expect(suggestion(bensPage, "command:status")).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(suggestion(bensPage, "command:status")).toContainText("Statusbot");
  await input.fill("/status api");
  await input.press("Enter");
  const reply = bensPage.getByTestId("command-reply");
  await expect(reply).toContainText("Only you see this answer");
  await expectField(input).toHaveValue("");
  await reply.getByTestId("command-reply-dismiss").click();
  await expect(reply).toHaveCount(0);

  // With another address, the same command posts into the channel as its bot, for everyone.
  await row.getByTestId("command-edit").click();
  const edit = page.getByTestId("edit-command-dialog");
  await expect(edit.getByTestId("command-bot")).toHaveCount(0);
  await edit.getByTestId("command-url-input").fill(`${PAGES}/post`);
  await edit.getByTestId("command-form-submit").click();
  await expect(page.getByTestId("toast-command-saved")).toBeVisible();
  await expect(edit).toBeHidden();
  await expect(row.getByTestId("command-url")).toHaveText(`${PAGES}/post`);

  await input.fill("/status api");
  await input.press("Enter");
  await expectField(input).toHaveValue("");
  await expect(bodyAt(bensPage, 1)).toHaveText("The command posted this");
  await expect(messageAt(bensPage, 1).getByTestId("message-author")).toHaveText("Statusbot");
  await expect(messageAt(bensPage, 1).getByTestId("bot-badge")).toBeVisible();

  // Removed, nobody can run it any more; its bot stays.
  await row.getByTestId("command-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-command-removed")).toBeVisible();
  await expect(page.getByTestId("commands-empty")).toBeVisible();
  await expect(page.locator('[data-testid="bot-card"][data-name="Statusbot"]')).toBeVisible();
  await expect(async () => {
    await input.fill("");
    await input.pressSequentially("/");
    await expect(suggestion(bensPage, "command:help")).toBeVisible({ timeout: 2_000 });
    await expect(suggestion(bensPage, "command:status")).toHaveCount(0, { timeout: 2_000 });
  }).toPass();
  await input.fill("");
});
