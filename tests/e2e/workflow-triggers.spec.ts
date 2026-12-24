import { randomUUID } from "node:crypto";
import { type Locator, type Page, request as playwrightRequest } from "@playwright/test";
import { confirmAlert, openView, type SpaceSeed } from "./support/app.ts";
import {
  type Conversation,
  call,
  conversationLink,
  createChannel,
  joinChannel,
  openChannelMenu,
  openConversation,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { openThread, pickEmoji, replyAt, thread } from "./support/interaction.ts";

// Workflows that start by themselves (docs/specification.md 3.25): built in the editor, they welcome whoever joins a
// channel, answer a message with a keyword in its thread and post what a call of their address hands over.

const ORIGIN = process.env.NACHO_E2E_ORIGIN ?? "https://app.nacho.localhost:8443";

/** Creates a workflow in the list's dialog, acting as a new bot, and returns its editor. */
async function newWorkflow(page: Page, name: string, botName: string): Promise<Locator> {
  await openView(page, "workflows");
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.getByTestId("workflow-name-input").fill(name);
  await dialog.getByTestId("workflow-bot-name-input").fill(botName);
  await dialog.getByTestId("create-workflow-submit").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  return editor;
}

/** Adds a step that sends a message and returns its card, open. */
async function addSendStep(page: Page, editor: Locator): Promise<Locator> {
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_message"]').click();
  const card = editor.getByTestId("workflow-step").last();
  await expect(card).toHaveAttribute("data-open", "true");
  return card;
}

/** Saves and publishes the workflow of the editor, then switches it on in the channel after the confirmation. */
async function saveAndSwitchOn(page: Page, editor: Locator, channel: Conversation): Promise<void> {
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  await editor.getByTestId("workflow-publish").click();
  await expect(page.getByTestId("toast-workflow-published")).toBeVisible();
  await editor.getByTestId("workflow-channel-choice").selectOption(channel.id);
  await editor.getByTestId("workflow-channel-activate").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-workflow-activated")).toBeVisible();
}

/** The channel's "Workflows" dialog of the page, open, with the workflow of this name in it. */
async function listedInChannel(page: Page, name: string): Promise<Locator> {
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-workflows").click();
  return page.getByTestId("channel-workflows-dialog").locator(`[data-testid="channel-workflow"][data-name="${name}"]`);
}

test("a workflow that welcomes whoever joins greets a colleague by name", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const onboarding = await createChannel(page, space, `onboarding-${randomUUID().slice(0, 8)}`);

  const editor = await newWorkflow(page, "Willkommen", "Pförtner");
  await editor.getByTestId("workflow-trigger-kind").selectOption("member_joined");
  // Somebody joining is no message: the workflow reads none, and a reply has no thread to go into.
  await expect(editor.getByTestId("workflow-reads-messages")).toHaveCount(0);
  const card = await addSendStep(page, editor);
  await expect(card.locator('[data-testid="step-destination"] option[value="thread"]')).toHaveCount(0);
  const text = card.getByTestId("step-text");
  await text.fill("Willkommen, !");
  await text.press("ArrowLeft");
  await card.getByTestId("step-insert-variable").click();
  // The menu is open once it lists whoever joined; only then does it say something that the message is not in it.
  const member = page.locator('[data-testid="step-variable"][data-name="trigger.member"]');
  await expect(member).toBeVisible();
  await expect(page.locator('[data-testid="step-variable"][data-name="trigger.message.text"]')).toHaveCount(0);
  await member.click();
  await expect(text).toHaveValue("Willkommen, {{trigger.member}}!");
  await saveAndSwitchOn(page, editor, onboarding);

  // Ben joins the channel on his own and is welcomed there by name.
  await joinChannel(bensPage, space, onboarding);
  await openConversation(bensPage, onboarding.name);
  const greeting = bensPage.locator('[data-testid="message"]', { hasText: "Willkommen" });
  await expect(greeting.getByTestId("message-author")).toHaveText("Pförtner");
  await expect(greeting.getByTestId("message-label")).toHaveText("Willkommen");
  await expect(greeting.getByTestId("mention")).toHaveAttribute("data-own", "true");

  // The channel tells Ben what starts it; it does not start by hand, and it reads no messages.
  const listed = await listedInChannel(bensPage, "Willkommen");
  await expect(listed).toHaveAttribute("data-startable", "false");
  await expect(listed.getByTestId("channel-workflow-trigger")).not.toBeEmpty();
  await expect(listed.getByTestId("channel-workflow-reads-messages")).toHaveCount(0);
});

test("a message with a keyword gets its answer in the thread", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);

  const editor = await newWorkflow(page, "Runbook", "Störungsdienst");
  await editor.getByTestId("workflow-trigger-kind").selectOption("message_posted");
  await expect(editor.getByTestId("workflow-reads-messages")).toBeVisible();
  // Keywords are a list of entries: "Add" puts focus into the new one, removing one passes it on.
  await editor.getByTestId("trigger-keyword-add").click();
  await expect(editor.getByTestId("trigger-keyword-input").nth(0)).toBeFocused();
  await page.keyboard.type("Störung");
  await editor.getByTestId("trigger-keyword-add").click();
  await page.keyboard.type("weg damit");
  await editor.getByTestId("trigger-keyword-remove").nth(1).click();
  await expect(editor.getByTestId("trigger-keyword-input")).toHaveCount(1);
  await expect(editor.getByTestId("trigger-keyword-input").nth(0)).toBeFocused();
  const card = await addSendStep(page, editor);
  await card.getByTestId("step-destination").selectOption("thread");
  await card.getByTestId("step-text").fill("Hier steht, was zu tun ist: {{trigger.message.link}}");
  await saveAndSwitchOn(page, editor, main);

  // Ben writes the keyword in another case, inside a sentence; the answer arrives in the thread of his message.
  const said = await sendMessage(bensPage, "Wir haben eine STÖRUNG im Netz");
  const saidId = await said.getAttribute("data-message-id");
  await expect(said.getByTestId("thread-summary")).toHaveAttribute("data-replies", "1");
  await openThread(bensPage, said);
  const answer = replyAt(bensPage, 1);
  await expect(answer.getByTestId("message-author")).toHaveText("Störungsdienst");
  await expect(answer).toContainText("Hier steht, was zu tun ist:");
  await expect(answer).toContainText(`/m/${saidId}`);
  await thread(bensPage).getByTestId("thread-close").click();
  await expect(thread(bensPage)).toHaveCount(0);

  // Everybody in the channel sees what starts it and that it reads the channel's messages.
  const listed = await listedInChannel(bensPage, "Runbook");
  await expect(listed.getByTestId("channel-workflow-trigger")).toContainText("Störung");
  await expect(listed.getByTestId("channel-workflow-reads-messages")).toBeVisible();

  // The history shows the run, started on its own, once it has ended: nothing keeps the history current.
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(editor.locator('[data-testid="workflow-run"][data-state="succeeded"]')).toHaveCount(1, {
      timeout: 1000,
    });
  }).toPass();
});

test("the emoji of a reaction trigger comes from the emoji picker, and publishing asks for it", async ({
  page,
  newSession,
}) => {
  const { main }: { space: SpaceSeed; main: Conversation } = await spaceWithTwo(page, newSession);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/workflows`, {
    name: "Tickets",
    trigger: { kind: "manual" },
    bot: { name: "Ticketbot" },
    steps: [{ id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text: "Neues Ticket" }],
  });
  await openView(page, "workflows");
  await page.locator('[data-testid="workflow-row"][data-name="Tickets"]').getByTestId("workflow-link").click();
  const editor = page.getByTestId("workflow-editor");
  await editor.getByTestId("workflow-trigger-kind").selectOption("reaction_added");
  await expect(editor.getByTestId("trigger-emoji-none")).toBeVisible();
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  // Without an emoji it does not publish: the editor says so at the field, before asking the server.
  await editor.getByTestId("workflow-publish").click();
  await expect(editor.getByTestId("trigger-emoji-error")).toHaveAttribute("data-code", "required");

  await editor.getByTestId("trigger-emoji-picker").click();
  await pickEmoji(page, "ticket", "🎫");
  await expect(editor.getByTestId("trigger-emoji-value")).toHaveText("🎫");
  await expect(editor.getByTestId("trigger-emoji-error")).toHaveCount(0);
  await editor.getByTestId("workflow-save").click();
  // Not the toast: that of the first save may still be there.
  await expect(editor.getByTestId("workflow-unsaved")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("workflow-editor").getByTestId("trigger-emoji-value")).toHaveText("🎫");
});

test("a service calls the address of a workflow, and the run posts what the call handed over", async ({
  page,
  newSession,
  context,
  baseURL,
}) => {
  const { anna, ben, bensPage, main } = await spaceWithTwo(page, newSession);
  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );

  const editor = await newWorkflow(page, "Build", "Buildserver");
  const workflowId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await editor.getByTestId("workflow-trigger-kind").selectOption("webhook");
  await expect(editor.getByTestId("trigger-variables-empty")).toBeVisible();
  // Two variables: who broke the build, by email address and required, and what broke, as a text.
  await editor.getByTestId("trigger-variable-add").click();
  await expect(editor.getByTestId("trigger-variable-key").nth(0)).toBeFocused();
  await page.keyboard.type("Wer");
  await editor.getByTestId("workflow-save").click();
  await expect(editor.getByTestId("trigger-variable-error")).toHaveAttribute("data-code", "invalid");
  await editor.getByTestId("trigger-variable-key").nth(0).fill("who");
  await editor.getByTestId("trigger-variable-type").nth(0).selectOption("member_email");
  await editor.getByTestId("trigger-variable-required").nth(0).click();
  await expect(editor.getByTestId("trigger-variable-required").nth(0)).toHaveAttribute("data-state", "checked");
  await editor.getByTestId("trigger-variable-add").click();
  await page.keyboard.type("what");

  // "Insert variable" offers them with their types; nobody starts such a run, so there is no `trigger.member`.
  const card = await addSendStep(page, editor);
  const text = card.getByTestId("step-text");
  await text.fill("Build kaputt: ");
  await card.getByTestId("step-insert-variable").click();
  // The menu is there with the declared variables before the absence of `trigger.member` says anything.
  await expect(page.locator('[data-testid="step-variable"][data-name="trigger.data.who"]')).toHaveAttribute(
    "data-type",
    "member",
  );
  await expect(page.locator('[data-testid="step-variable"][data-name="trigger.member"]')).toHaveCount(0);
  await page.locator('[data-testid="step-variable"][data-name="trigger.data.what"]').click();
  await expect(text).toHaveValue("Build kaputt: {{trigger.data.what}}");
  await text.fill("{{trigger.data.who}}, Build kaputt: {{trigger.data.what}}");
  await saveAndSwitchOn(page, editor, main);

  // The address is shown once, with the focus on it, and with an example call that hands over both variables: Anna's
  // own address, so that it runs as it is.
  const notice = editor.getByTestId("workflow-address");
  await expect(notice.getByTestId("workflow-address-url")).toBeFocused();
  const address = await notice.getByTestId("workflow-address-url").inputValue();
  expect(address).toMatch(new RegExp(`^${ORIGIN}/hooks/workflows/[0-9a-f-]{36}/[A-Za-z0-9_-]{43}$`));
  const example = notice.getByTestId("workflow-address-example");
  await expect(example).toContainText(address);
  await expect(example).toContainText(`"who":"${anna.email}"`);
  await expect(example).toContainText('"what"');
  await notice.getByTestId("workflow-address-copy").click();
  await expect(page.getByTestId("toast-workflow-address-copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);
  await notice.getByTestId("workflow-address-done").click();
  await expect(notice).toHaveCount(0);
  const row = editor.locator(`[data-testid="workflow-channel"][data-conversation-id="${main.id}"]`);
  await expect(row).toHaveAttribute("data-has-address", "true");
  // The focus goes back to the channel the address belongs to.
  await expect(row.getByTestId("workflow-channel-readdress")).toBeFocused();

  // A service calls it: no session, no token, no origin; Ben's address in capitals still finds Ben.
  const service = await playwrightRequest.newContext();
  const call = (url: string, data: Record<string, string>, key?: string) =>
    service.post(url, { data, headers: key === undefined ? {} : { "Idempotency-Key": key } });
  const started = await call(address, { who: ben.email.toUpperCase(), what: "Tests rot" }, "build-1");
  expect(started.status()).toBe(202);
  expect(started.headers()["set-cookie"]).toBeUndefined();
  const { runId } = await started.json();
  const message = bensPage.locator('[data-testid="message"]', { hasText: "Build kaputt: Tests rot" });
  await expect(message.getByTestId("message-author")).toHaveText("Buildserver");
  await expect(message.getByTestId("mention")).toHaveAttribute("data-own", "true");
  // The same key again returns the first run and starts nothing; a call without the required variable is refused.
  const repeated = await call(address, { who: ben.email, what: "Tests rot" }, "build-1");
  expect(repeated.status()).toBe(202);
  expect((await repeated.json()).runId).toBe(runId);
  expect((await call(address, { what: "Tests rot" })).status()).toBe(400);
  // The message goes out before the run ends: the history is asked again until it has ended.
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(editor.locator('[data-testid="workflow-run"][data-state="succeeded"]')).toHaveCount(1, {
      timeout: 1000,
    });
  }).toPass();

  // "New address" asks first; the old one stops at once. While the answer is on its way, leaving the page asks first:
  // the new address is in that answer only.
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(
    "**/addresses",
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  await row.getByTestId("workflow-channel-readdress").click();
  await confirmAlert(page);
  await conversationLink(page, main.name).click();
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  answer();
  const replaced = await notice.getByTestId("workflow-address-url").inputValue();
  expect(replaced).not.toBe(address);
  // A copy that finishes only after "Done" confirms nothing: the address after it still has to be copied or confirmed.
  await page.evaluate(() => {
    let finish = () => {};
    // Resolves the copy, then gives the page a moment to show what came of it.
    const finishCopy = () => {
      finish();
      return new Promise((settled) => setTimeout(settled, 200));
    };
    Object.assign(window, { finishCopy });
    navigator.clipboard.writeText = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
  });
  await notice.getByTestId("workflow-address-copy").click();
  await notice.getByTestId("workflow-address-done").click();
  await expect(row.getByTestId("workflow-channel-readdress")).toBeFocused();
  await row.getByTestId("workflow-channel-readdress").click();
  await confirmAlert(page);
  const latest = await notice.getByTestId("workflow-address-url").inputValue();
  expect(latest).not.toBe(replaced);
  await page.evaluate(() => (window as unknown as { finishCopy: () => Promise<void> }).finishCopy());
  await expect(notice.locator("[data-unsaved]")).toHaveCount(1);
  await notice.getByTestId("workflow-address-done").click();
  await expect(row.getByTestId("workflow-channel-readdress")).toBeFocused();
  expect((await call(address, { who: ben.email })).status()).toBe(404);
  expect((await call(replaced, { who: ben.email })).status()).toBe(404);
  expect((await call(latest, { who: ben.email, what: "wieder grün" })).status()).toBe(202);
  await expect(bensPage.locator('[data-testid="message"]', { hasText: "Build kaputt: wieder grün" })).toBeVisible();

  // In the channel's "Workflows" dialog, switching on shows the address in place of the list; closing asks first, and
  // "Done" brings the list back with the focus on the workflow's "Edit".
  await openConversation(page, main.name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-workflows").click();
  const dialog = page.getByTestId("channel-workflows-dialog");
  const listed = dialog.locator(`[data-testid="channel-workflow"][data-workflow-id="${workflowId}"]`);
  await listed.getByTestId("channel-workflow-deactivate").click();
  await expect(listed).toHaveCount(0);
  await dialog.getByTestId("channel-workflow-choice").selectOption(workflowId);
  await dialog.getByTestId("channel-workflow-activate").click();
  await confirmAlert(page);
  const inDialog = dialog.getByTestId("workflow-address");
  await expect(inDialog.getByTestId("workflow-address-url")).toBeFocused();
  await expect(dialog.getByTestId("channel-workflows")).toHaveCount(0);
  const fromDialog = await inDialog.getByTestId("workflow-address-url").inputValue();
  expect(fromDialog).not.toBe(latest);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(inDialog).toBeVisible();
  await inDialog.getByTestId("workflow-address-done").click();
  await expect(listed.getByTestId("channel-workflow-edit")).toBeFocused();
  expect((await call(latest, { who: ben.email })).status()).toBe(404);
  expect((await call(fromDialog, { who: ben.email, what: "aus dem Dialog" })).status()).toBe(202);
  await expect(bensPage.locator('[data-testid="message"]', { hasText: "Build kaputt: aus dem Dialog" })).toBeVisible();
  await service.dispose();
});
