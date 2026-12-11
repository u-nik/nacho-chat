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
  const row = dialog.locator('[data-testid="webhook-row"][data-bot="Alerts"]');
  await expect(row).toHaveAttribute("data-state", "active");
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

  // Revoked, the address no longer posts; the webhook stays in the list as revoked.
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-webhooks").click();
  await row.getByTestId("webhook-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-webhook-revoked")).toBeVisible();
  await expect(row).toHaveAttribute("data-state", "revoked");
  await expect(row.getByTestId("webhook-revoke")).toHaveCount(0);
  const refused = await service.post(address, { data: { text: "Zu spät" } });
  expect(refused.status()).toBe(404);
  expect((await refused.json()).code).toBe("not_found");
  await service.dispose();
});
