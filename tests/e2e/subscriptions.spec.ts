import { randomUUID } from "node:crypto";
import { type Page, request as playwrightRequest } from "@playwright/test";
import { confirmAlert, openSpaceMenu, openView } from "./support/app.ts";
import { addToChannel, call, openConversation, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";

const ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";
// The local cluster's page server stands in for the address of a subscription (dev/manifests/pages.yaml), the one
// host inside the cluster the guard lets worker and api call: /events answers the challenge with its value and every
// other call with 204, /events/down answers nothing usable.
const EVENTS = "http://nacho-pages.nacho.svc.cluster.local/events";

/** The card of a bot on the "Integrations" page. */
function botCard(page: Page, name: string) {
  return page.locator(`[data-testid="bot-card"][data-name=${JSON.stringify(name)}]`);
}

test("a bot hears of a mention through its subscription and answers in the channel", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben is a member: subscriptions, like bots, are managed by owners and admins.
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-integrations")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  // The bot, in the channel, with a token to answer with: what integrations.spec.ts covers in the UI.
  const bot = await call<{ id: string }>(page, "POST", `/api/v1/spaces/${main.spaceId}/bots`, { name: "Helfer" });
  await addToChannel(page, main, bot.id);
  const token = await call<{ secret: string }>(page, "POST", `/api/v1/spaces/${main.spaceId}/bots/${bot.id}/tokens`, {
    name: "Antworten",
    scopes: ["messages:write"],
  });

  await openView(page, "integrations");
  const card = botCard(page, "Helfer");
  await expect(card.getByTestId("subscriptions-empty")).toBeVisible();
  await card.getByTestId("subscription-create").click();
  const dialog = page.getByTestId("create-subscription-dialog");
  // Mentions are what a new subscription hears of; at least one type stays chosen.
  const mentioned = dialog.locator('[data-testid="subscription-type"][data-type="bot.mentioned"]');
  await expect(mentioned).toHaveAttribute("aria-checked", "true");
  await mentioned.click();
  await dialog.getByTestId("subscription-url-input").fill(EVENTS);
  await dialog.getByTestId("subscription-form-submit").click();
  await expect(dialog.getByTestId("subscription-types-error")).toHaveAttribute("data-code", "required");
  await mentioned.click();
  // An address that does not answer the challenge gets no subscription; the form says so. The browser reports the
  // answer, 502 like a failed command, in its console.
  guard.allowStatus(502, `/api/v1/spaces/${main.spaceId}/bots/${bot.id}/event-subscriptions`);
  await dialog.getByTestId("subscription-url-input").fill(`${EVENTS}/down`);
  await dialog.getByTestId("subscription-form-submit").click();
  await expect(dialog.getByTestId("subscription-form-error")).toHaveAttribute("data-code", "challenge_failed");
  await dialog.getByTestId("subscription-url-input").fill(EVENTS);
  await dialog.locator('[data-testid="subscription-type"][data-type="message.created"]').click();
  await dialog.getByTestId("subscription-form-submit").click();

  // The secret is shown once; closing before it is copied or confirmed asks first.
  const secret = await dialog.getByTestId("created-subscription-secret").inputValue();
  expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await dialog.getByTestId("created-subscription-done").click();
  await expect(dialog).toBeHidden();
  const row = card.getByTestId("subscription-row");
  await expect(row).toHaveAttribute("data-state", "active");
  await expect(row.getByTestId("subscription-url")).toHaveText(EVENTS);
  await expect(row.getByTestId("subscription-types-shown").getByRole("listitem")).toHaveCount(2);

  // Ben mentions the bot; its address is told, and the list of the last calls shows how that went.
  await openConversation(bensPage, main.name);
  await call(bensPage, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    clientId: randomUUID(),
    body: `<@${bot.id}> wie spät ist es?`,
  });
  await row.getByTestId("subscription-calls").click();
  const mention = row.locator('[data-testid="delivery-row"][data-type="bot.mentioned"]');
  const created = row.locator('[data-testid="delivery-row"][data-type="message.created"]');
  // The two calls are jobs of their own: the list reloads until both are in.
  await expect(async () => {
    await row.getByTestId("deliveries-refresh").click();
    await expect(mention).toHaveAttribute("data-state", "delivered", { timeout: 2_000 });
    await expect(created).toHaveAttribute("data-state", "delivered", { timeout: 2_000 });
  }).toPass();
  await expect(mention.getByTestId("delivery-details")).toContainText("204");

  // The bot answers the way a script does, with its token; Ben sees the answer, marked as the bot's.
  const api = await playwrightRequest.newContext({ baseURL: ORIGIN });
  const answered = await api.post(`/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    headers: { Authorization: `Bearer ${token.secret}` },
    data: { clientId: randomUUID(), body: "Zeit fürs Ausliefern" },
  });
  expect(answered.status()).toBe(201);
  await api.dispose();
  const answer = bensPage.locator('[data-testid="message"]', { hasText: "Zeit fürs Ausliefern" });
  await expect(answer.getByTestId("message-author")).toHaveText("Helfer");
  await expect(answer.getByTestId("bot-badge")).toBeVisible();

  // A test event goes out at once and is the newest of the last calls.
  await row.getByTestId("subscription-test").click();
  await expect(page.getByTestId("toast-subscription-tested")).toBeVisible();
  await expect(row.getByTestId("delivery-row").first()).toHaveAttribute("data-type", "test");

  // A new secret is shown once as well.
  await row.getByTestId("subscription-reissue").click();
  await confirmAlert(page);
  const secretDialog = page.getByTestId("subscription-secret-dialog");
  const renewed = await secretDialog.getByTestId("created-subscription-secret").inputValue();
  expect(renewed).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(renewed).not.toBe(secret);
  await secretDialog.getByTestId("created-subscription-done").click();
  await expect(secretDialog).toBeHidden();

  // Removed, the bot hears nothing any more; it stays.
  await row.getByTestId("subscription-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-subscription-removed")).toBeVisible();
  await expect(card.getByTestId("subscriptions-empty")).toBeVisible();
});
