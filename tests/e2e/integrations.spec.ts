import { randomUUID } from "node:crypto";
import { type APIRequestContext, type Page, type Route, request as playwrightRequest } from "@playwright/test";
import { confirmAlert, createSpace, memberRow, muteEvents, openSpaceMenu, openView, signUp } from "./support/app.ts";
import {
  addToChannel,
  channelMemberRow,
  conversationLink,
  memberOption,
  openChannelMembers,
  openConversation,
  openDirect,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

const ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";

/** A client the way a script uses the API: no cookies, no origin, no CSRF header; only the token. */
async function script(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: ORIGIN });
}

/** The card of a bot on the "Integrations" page. */
function botCard(page: Page, name: string) {
  return page.locator(`[data-testid="bot-card"][data-name=${JSON.stringify(name)}]`);
}

/** Creates a bot on the "Integrations" page and returns its member ID. */
async function createBot(page: Page, name: string, description: string): Promise<string> {
  await page.getByTestId("bot-create").click();
  const dialog = page.getByTestId("create-bot-dialog");
  await dialog.getByTestId("bot-name-input").fill(name);
  await dialog.getByTestId("bot-description-input").fill(description);
  await dialog.getByTestId("bot-form-submit").click();
  await expect(page.getByTestId("toast-bot-created")).toBeVisible();
  await expect(dialog).toBeHidden();
  const card = botCard(page, name);
  await expect(card).toBeVisible();
  const id = await card.getAttribute("data-bot-id");
  expect(id).not.toBeNull();
  return id ?? "";
}

test("a bot posts into its channel with a token, marked as a bot, until its token is revoked", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, ben, main } = await spaceWithTwo(page, newSession);
  // Ben is a member: administration of bots is not his.
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-integrations")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");

  await openView(page, "integrations");
  await expect(page.getByTestId("bots-empty")).toBeVisible();
  // A script needs the ID of the space in its paths; the page names it.
  await expect(page.getByTestId("integrations-space-id")).toHaveText(main.spaceId);
  const botId = await createBot(page, "Deploy", "Meldet, was ausgeliefert wurde");
  const card = botCard(page, "Deploy");
  await expect(card.getByTestId("bot-description")).toHaveText("Meldet, was ausgeliefert wurde");
  await expect(card.getByTestId("tokens-empty")).toBeVisible();
  // A bot joins no channel by itself: whoever may add members adds it where it is to post.
  await addToChannel(page, main, botId);
  // A direct message with it carries its mark in the sidebar and in the header.
  await openDirect(page, space, [botId]);
  await openConversation(page, "Deploy");
  await expect(page.getByTestId("conversation-header").getByTestId("bot-badge")).toBeVisible();
  await expect(conversationLink(page, "Deploy").getByTestId("conversation-link-bot")).toBeVisible();
  await openView(page, "integrations");

  // A token is shown once; only messages:write is ticked from the start.
  await card.getByTestId("token-create").click();
  const dialog = page.getByTestId("token-dialog");
  await dialog.getByTestId("token-name-input").fill("CI");
  await expect(dialog.locator('[data-testid="token-scope"][data-scope="messages:write"]')).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(dialog.locator('[data-testid="token-scope"][data-scope="messages:read"]')).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await dialog.getByTestId("token-form-submit").click();
  const secret = await dialog.getByTestId("created-token-secret").inputValue();
  expect(secret).toMatch(/^nacho_bot_[A-Za-z0-9_-]{43}$/);
  await dialog.getByTestId("created-token-done").click();
  await expect(dialog).toBeHidden();
  const token = card.locator('[data-testid="token-row"][data-name="CI"]');
  await expect(token).toBeVisible();
  await expect(token.getByTestId("token-scope-badge")).toHaveText(["messages:write"]);

  // The script posts into the main channel; both people see it at once, with the mark of a bot.
  await openConversation(bensPage, main.name);
  const api = await script();
  const posted = await api.post(`/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    headers: { Authorization: `Bearer ${secret}` },
    data: { clientId: randomUUID(), body: "Version 1.2 ist ausgeliefert" },
  });
  expect(posted.status()).toBe(201);
  expect(posted.headers()["set-cookie"]).toBeUndefined();
  const message = bensPage.locator('[data-testid="message"]', { hasText: "Version 1.2 ist ausgeliefert" });
  await expect(message.getByTestId("message-author")).toHaveText("Deploy");
  await expect(message.getByTestId("bot-badge")).toBeVisible();
  // What its scopes do not allow, it cannot do: reading the history needs messages:read.
  const read = await api.get(`/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  expect(read.status()).toBe(403);
  expect((await read.json()).code).toBe("insufficient_scope");

  // The member list asks for everybody but the bots: the bot has its place on "Integrations" alone.
  const memberList = (url: URL) => url.pathname === `/api/v1/spaces/${main.spaceId}/members`;
  const asked = bensPage.waitForRequest((request) => {
    const url = new URL(request.url());
    return memberList(url) && url.searchParams.get("bots") === "false";
  });
  await openView(bensPage, "members");
  await asked;
  await expect(memberRow(bensPage, ben)).toBeVisible();
  await expect(bensPage.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  await expect(memberRow(bensPage, { name: "Deploy" })).toHaveCount(0);
  // A pod of the previous release does not know the parameter and names the bot all the same: the list leaves it out.
  let named = false;
  const asBefore = async (route: Route) => {
    const url = new URL(route.request().url());
    url.searchParams.delete("bots");
    const response = await route.fetch({ url: url.toString() });
    const list: { items: { kind: string }[] } = await response.json();
    named ||= list.items.some((member) => member.kind === "bot");
    return route.fulfill({ response });
  };
  await bensPage.route(memberList, asBefore);
  await bensPage.reload();
  await expect(memberRow(bensPage, ben)).toBeVisible();
  await expect(bensPage.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  expect(named, "the answer without the parameter names the bot").toBe(true);
  await expect(memberRow(bensPage, { name: "Deploy" })).toHaveCount(0);
  await bensPage.unroute(memberList, asBefore);

  // Revoked, the token no longer counts.
  await token.getByTestId("token-revoke").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-token-revoked")).toBeVisible();
  await expect(card.getByTestId("tokens-empty")).toBeVisible();
  const after = await api.post(`/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    headers: { Authorization: `Bearer ${secret}` },
    data: { clientId: randomUUID(), body: "zu spät" },
  });
  expect(after.status()).toBe(401);

  // Removed, the bot leaves the list; what it wrote stays.
  await card.getByTestId("bot-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-bot-removed")).toBeVisible();
  await expect(page.getByTestId("bots-empty")).toBeVisible();
  await openConversation(bensPage, main.name);
  await expect(bensPage.locator('[data-testid="message"]', { hasText: "Version 1.2 ist ausgeliefert" })).toBeVisible();
  await api.dispose();
});

test("members manage bots only where the space allows it", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await openView(page, "settings");
  const managing = page.getByTestId("setting-membersMayManageBots");
  await expect(managing).toHaveAttribute("aria-checked", "false");
  await managing.click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // The member learns of it through the event and gets the page.
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-integrations")).toBeVisible();
  await bensPage.getByTestId("nav-integrations").click();
  await expect(bensPage.getByTestId("integrations")).toBeVisible();
  await createBot(bensPage, "Bens Helfer", "");
});

test("whoever may not manage bots is told so on the page", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  await bensPage.goto(`/s/${space.slug}/integrations`);
  await expect(bensPage.getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("bot-create")).toHaveCount(0);
  await openView(page, "integrations");
  await expect(page.getByTestId("bot-create")).toBeVisible();
});

test("the form of a bot keeps what somebody else saved meanwhile", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "integrations");
  const botId = await createBot(page, "Deploy", "Meldet Auslieferungen");
  const spaceId = (await page.getByTestId("integrations-space-id").textContent()) ?? "";
  const card = botCard(page, "Deploy");

  await card.getByTestId("bot-edit").click();
  const dialog = page.getByTestId("edit-bot-dialog");
  await dialog.getByTestId("bot-name-input").fill("Deployer");
  // Another tab of an admin changes the description now; the event brings the newer state.
  const path = `/api/v1/spaces/${spaceId}/bots/${botId}`;
  const current = await page.request.get(path);
  const changed = await page.request.patch(path, {
    headers: { Origin: ORIGIN, "X-Nacho-Csrf": "1", "If-Match": current.headers().etag ?? "" },
    data: { description: "Meldet jede Auslieferung" },
  });
  expect(changed.status()).toBe(200);
  await expect(dialog.getByTestId("conflict-notice")).toBeVisible();
  await expect(dialog.getByTestId("bot-form-submit")).toBeDisabled();

  // Keeping the own input puts it on top of the newer state: only the name goes out.
  await dialog.getByTestId("conflict-keep").click();
  const sent = page.waitForRequest((request) => request.method() === "PATCH" && request.url().endsWith(botId));
  await dialog.getByTestId("bot-form-submit").click();
  expect((await sent).postDataJSON()).toEqual({ name: "Deployer" });
  await expect(page.getByTestId("toast-bot-saved")).toBeVisible();
  const renamed = botCard(page, "Deployer");
  await expect(renamed.getByTestId("bot-description")).toHaveText("Meldet jede Auslieferung");
});

test("a bot joins the main channel only where somebody adds it, and can be taken out again", async ({
  page,
  newSession,
}) => {
  const { main, ben } = await spaceWithTwo(page, newSession);
  await openView(page, "integrations");
  await createBot(page, "Deploy", "");
  await openConversation(page, main.name);
  await openChannelMembers(page);
  await expect(channelMemberRow(page, { name: "Deploy" })).toHaveCount(0);
  // No person can be taken out of the main channel.
  await expect(channelMemberRow(page, ben).getByTestId("channel-member-remove")).toHaveCount(0);

  // "Add" offers whoever is not in it yet: in the main channel, only bots.
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await memberOption(page, { name: "Deploy" }).click();
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("toast-channel-members-added")).toBeVisible();
  const row = channelMemberRow(page, { name: "Deploy" });
  await expect(row.getByTestId("bot-badge")).toBeVisible();

  await row.getByTestId("channel-member-remove").click();
  await confirmAlert(page);
  await expect(row).toHaveCount(0);
});

test("saving a bot on a version that is outdated shows the conflict, not an error", async ({ page, guard }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "integrations");
  const botId = await createBot(page, "Deploy", "Meldet Auslieferungen");
  const spaceId = (await page.getByTestId("integrations-space-id").textContent()) ?? "";
  // This tab misses what happens elsewhere: it learns of the other change only from the answer to its own.
  await muteEvents(page);
  await page.reload();
  const card = botCard(page, "Deploy");
  await card.getByTestId("bot-edit").click();
  const dialog = page.getByTestId("edit-bot-dialog");
  await dialog.getByTestId("bot-name-input").fill("Deployer");
  const path = `/api/v1/spaces/${spaceId}/bots/${botId}`;
  const current = await page.request.get(path);
  const changed = await page.request.patch(path, {
    headers: { Origin: ORIGIN, "X-Nacho-Csrf": "1", "If-Match": current.headers().etag ?? "" },
    data: { description: "Meldet jede Auslieferung" },
  });
  expect(changed.status()).toBe(200);

  guard.allowStatus(412, path);
  await dialog.getByTestId("bot-form-submit").click();
  await expect(dialog.getByTestId("conflict-notice")).toBeVisible();
  await expect(dialog.getByTestId("bot-form-error")).toHaveCount(0);
  await expect(dialog.getByTestId("bot-name-input")).toHaveValue("Deployer");
  await dialog.getByTestId("conflict-keep").click();
  await dialog.getByTestId("bot-form-submit").click();
  await expect(page.getByTestId("toast-bot-saved")).toBeVisible();
  await expect(botCard(page, "Deployer").getByTestId("bot-description")).toHaveText("Meldet jede Auslieferung");
});
