import { request as playwrightRequest } from "@playwright/test";
import { confirmAlert } from "./support/app.ts";
import { openChannelMenu, openConversation, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";

const ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";

test("a webhook created in the channel's menu posts into the channel as its bot, until it is revoked", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben is a member: without the space's setting, webhooks are not his.
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-members")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-menu-webhooks")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-webhooks").click();
  const dialog = page.getByTestId("channel-webhooks-dialog");
  await expect(dialog.getByTestId("webhooks-empty")).toBeVisible();
  // Back from a form with input: the list closes without asking about input that is gone.
  await dialog.getByTestId("webhook-create").click();
  await dialog.getByTestId("webhook-name-input").fill("Egal");
  await dialog.getByTestId("webhook-form-back").click();
  await expect(dialog.getByTestId("webhooks-empty")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);

  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-webhooks").click();
  await dialog.getByTestId("webhook-create").click();
  await expect(dialog.getByTestId("webhook-bot")).toHaveValue("");
  await dialog.getByTestId("webhook-name-input").fill("Alerts");
  await dialog.getByTestId("webhook-form-submit").click();

  // The address is shown once, with an example call that holds it.
  const address = await dialog.getByTestId("created-webhook-url").inputValue();
  expect(address).toMatch(new RegExp(`^${ORIGIN}/hooks/[0-9a-f-]{36}/[A-Za-z0-9_-]{43}$`));
  await expect(dialog.getByTestId("created-webhook-example")).toContainText(address);
  // Closing before it is copied or confirmed asks first.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await dialog.getByTestId("created-webhook-done").click();
  const id = address.split("/")[4];
  const row = dialog.locator(`[data-testid="webhook-row"][data-webhook-id="${id}"]`);
  await expect(row).toHaveAttribute("data-state", "active");
  await expect(row).toHaveAttribute("data-bot", "Alerts");
  await expect(row.getByTestId("bot-badge")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // A service calls the address: no session, no token, no origin.
  await openConversation(bensPage, main.name);
  const service = await playwrightRequest.newContext();
  const posted = await service.post(address, { data: { text: "Deploy fertig", username: "CI", iconEmoji: "🚀" } });
  expect(posted.status()).toBe(200);
  expect(posted.headers()["set-cookie"]).toBeUndefined();
  const answer = await posted.json();
  expect(answer.permalink).toContain(answer.id);
  // Ben sees it at once: the bot with its mark, and the label next to it, never in its place.
  const message = bensPage.locator('[data-testid="message"]', { hasText: "Deploy fertig" });
  await expect(message).toHaveAttribute("data-message-id", answer.id);
  await expect(message.getByTestId("message-author")).toHaveText("Alerts");
  await expect(message.getByTestId("bot-badge")).toBeVisible();
  await expect(message.getByTestId("message-label")).toHaveText("🚀CI");

  // A new address: the ID stays, the old address stops, the new one is shown once.
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-webhooks").click();
  await row.getByTestId("webhook-reissue").click();
  await confirmAlert(page);
  const replaced = await dialog.getByTestId("created-webhook-url").inputValue();
  expect(replaced).toMatch(new RegExp(`^${ORIGIN}/hooks/${id}/[A-Za-z0-9_-]{43}$`));
  expect(replaced).not.toBe(address);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await dialog.getByTestId("created-webhook-done").click();
  await expect(row).toHaveAttribute("data-state", "active");
  expect((await service.post(address, { data: { text: "Alte Adresse" } })).status()).toBe(404);
  expect((await service.post(replaced, { data: { text: "Neue Adresse" } })).status()).toBe(200);
  await expect(bensPage.locator('[data-testid="message"]', { hasText: "Neue Adresse" })).toBeVisible();

  // A second webhook of the same bot, which may address everybody: Anna is an owner and may grant it.
  await dialog.getByTestId("webhook-create").click();
  await dialog.getByTestId("webhook-bot").selectOption({ label: "Alerts" });
  await expect(dialog.getByTestId("webhook-name-input")).toHaveCount(0);
  await dialog.getByTestId("webhook-mention-channel").click();
  await dialog.getByTestId("webhook-form-submit").click();
  const loud = await dialog.getByTestId("created-webhook-url").inputValue();
  await dialog.getByTestId("created-webhook-done").click();
  const loudRow = dialog.locator(`[data-testid="webhook-row"][data-webhook-id="${loud.split("/")[4]}"]`);
  await expect(loudRow).toHaveAttribute("data-bot", "Alerts");
  await expect(loudRow.getByTestId("webhook-mention-channel-badge")).toBeVisible();
  await expect(row.getByTestId("webhook-mention-channel-badge")).toHaveCount(0);
  expect((await service.post(loud, { data: { text: "<@channel> Wartung um 18 Uhr" } })).status()).toBe(200);
  const broadcast = bensPage.locator('[data-testid="message"]', { hasText: "Wartung um 18 Uhr" });
  await expect(broadcast.getByTestId("mention")).toHaveAttribute("data-mention", "channel");
  // The first one may not.
  expect((await service.post(replaced, { data: { text: "<@channel> Nicht erlaubt" } })).status()).toBe(403);

  // Revoked, the address no longer posts; the webhook stays in the list as revoked.
  await row.getByTestId("webhook-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-webhook-revoked")).toBeVisible();
  await expect(row).toHaveAttribute("data-state", "revoked");
  await expect(row.getByTestId("webhook-revoke")).toHaveCount(0);
  await expect(loudRow).toHaveAttribute("data-state", "active");
  const refused = await service.post(replaced, { data: { text: "Zu spät" } });
  expect(refused.status()).toBe(404);
  expect((await refused.json()).code).toBe("not_found");
  await service.dispose();
});
