import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { confirmAlert, openView, type SpaceSeed } from "./support/app.ts";
import {
  type Conversation,
  call,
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
// channel and answer a message with a keyword in its thread.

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
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("workflow-editor").getByTestId("trigger-emoji-value")).toHaveText("🎫");
});
