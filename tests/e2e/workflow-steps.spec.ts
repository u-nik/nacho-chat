import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { confirmAlert, openView } from "./support/app.ts";
import {
  type Conversation,
  call,
  conversationLink,
  createChannel,
  history,
  ownMemberId,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { openThread, pickEmoji, replyAt } from "./support/interaction.ts";

// The steps that wait, go on only if, react and add somebody to a channel (docs/specification.md 3.25): built in the
// editor, a workflow reacts to a request, waits a minute and answers in its thread; a condition that does not hold stops
// a run, and the history says where; and a workflow brings a member into a second channel.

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

/** Adds a step of this type and returns its card, open. */
async function addStep(page: Page, editor: Locator, type: string): Promise<Locator> {
  await editor.getByTestId("workflow-step-add").click();
  await page.locator(`[data-testid="workflow-step-type"][data-type="${type}"]`).click();
  const card = editor.getByTestId("workflow-step").last();
  await expect(card).toHaveAttribute("data-open", "true");
  await expect(card).toHaveAttribute("data-type", type);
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

/** The runs of the editor's history in this state, once a refresh shows them: nothing keeps the history current. */
async function runsIn(editor: Locator, state: string, count: number): Promise<Locator> {
  const runs = editor.locator(`[data-testid="workflow-run"][data-state="${state}"]`);
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(runs).toHaveCount(count, { timeout: 1000 });
  }).toPass();
  return runs;
}

test("a workflow reacts to a request, waits a minute and then answers in its thread", async ({ page, newSession }) => {
  // The wait is a real minute: the job of the queue comes at its time.
  test.setTimeout(180_000);
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const editor = await newWorkflow(page, "Anfragen", "Empfang");
  await editor.getByTestId("workflow-trigger-kind").selectOption("message_posted");
  await editor.getByTestId("trigger-keyword-add").click();
  await page.keyboard.type("Anfrage");

  // Under a trigger with a message, reacting is offered and its form needs no note (the second test has the start by
  // hand, which offers it disabled).
  const react = await addStep(page, editor, "add_reaction");
  await expect(react.getByTestId("reaction-needs-message")).toHaveCount(0);
  await react.getByTestId("reaction-emoji-picker").click();
  await pickEmoji(page, "augen", "👀");
  await expect(react.getByTestId("reaction-emoji-value")).toHaveText("👀");
  await expect(react.getByTestId("workflow-step-summary")).toContainText("👀");

  const wait = await addStep(page, editor, "delay");
  await wait.getByTestId("delay-amount").fill("1");
  await wait.getByTestId("delay-unit").selectOption("minutes");
  await expect(wait.getByTestId("workflow-step-summary")).toContainText("1 Minute");

  const answer = await addStep(page, editor, "send_message");
  await answer.getByTestId("step-destination").selectOption("thread");
  await answer.getByTestId("step-text").fill("Danke, wir kümmern uns darum.");
  await saveAndSwitchOn(page, editor, main);

  // Ben asks; the bot marks his message at once, and the run waits.
  const asked = await sendMessage(bensPage, "Eine Anfrage: neuer Laptop");
  await expect(asked.locator('[data-testid="reaction"][data-emoji="👀"]')).toHaveAttribute("data-count", "1");
  const waiting = await runsIn(editor, "waiting", 1);
  await expect(waiting.getByTestId("workflow-run-waiting")).toContainText("Wartet bis");
  await expect(waiting.getByTestId("workflow-run-message")).toHaveCount(0);
  await expect(asked.getByTestId("thread-summary")).toHaveCount(0);

  // A minute later the answer is in the thread of his message, and the run has succeeded.
  await expect(asked.getByTestId("thread-summary")).toHaveAttribute("data-replies", "1", { timeout: 120_000 });
  await openThread(bensPage, asked);
  await expect(replyAt(bensPage, 1)).toContainText("Danke, wir kümmern uns darum.");
  const done = await runsIn(editor, "succeeded", 1);
  await done.getByTestId("workflow-run-toggle").click();
  await expect(done.getByTestId("workflow-run-step")).toHaveCount(3);
  await expect(done.locator('[data-testid="workflow-run-step"][data-outcome="succeeded"]')).toHaveCount(3);
});

test("a condition that does not hold stops the run, and the history says at which step", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);
  const editor = await newWorkflow(page, "Nur Anna", "Türsteher");
  // Without a message to react to, reacting is offered disabled, with the reason.
  await editor.getByTestId("workflow-step-add").click();
  const reacting = page.locator('[data-testid="workflow-step-type"][data-type="add_reaction"]');
  await expect(reacting).toHaveAttribute("data-disabled-reason", "needs_message");
  await expect(reacting).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  const check = await addStep(page, editor, "condition");
  const row = check.getByTestId("condition").first();
  await expect(row.getByTestId("condition-variable")).toHaveValue("trigger.member");
  await expect(row.getByTestId("condition-operator")).toHaveValue("is");
  await row
    .getByTestId("condition-member")
    .locator(`[data-testid="member-option"][data-member-id="${annasId}"]`)
    .click();
  // A second condition on a text, then taken out again: focus goes to the one before it.
  await check.getByTestId("condition-add").click();
  const second = check.getByTestId("condition").nth(1);
  await expect(second.getByTestId("condition-variable")).toBeFocused();
  await second.getByTestId("condition-variable").selectOption("workflow.name");
  await expect(second.getByTestId("condition-operator")).toHaveValue("equals");
  await second.getByTestId("condition-value").fill("nur anna");
  await expect(check.getByTestId("workflow-step-summary")).toContainText("2");
  await second.getByTestId("condition-remove").click();
  await expect(check.getByTestId("condition")).toHaveCount(1);
  await expect(row.getByTestId("condition-variable")).toBeFocused();
  const send = await addStep(page, editor, "send_message");
  await send.getByTestId("step-text").fill("Anna hat gefragt.");
  await saveAndSwitchOn(page, editor, main);
  const workflowId = new URL(page.url()).pathname.split("/").at(-1) ?? "";

  // Ben starts it: the condition does not hold for him, and nothing is sent.
  await call(bensPage, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId,
    clientId: randomUUID(),
  });
  const stopped = await runsIn(editor, "stopped", 1);
  await expect(stopped.getByTestId("workflow-run-state")).toHaveText("Angehalten");
  await expect(stopped.getByTestId("workflow-run-stopped")).toHaveAttribute("data-position", "1");
  await expect(stopped.getByTestId("workflow-run-failure")).toHaveCount(0);
  await stopped.getByTestId("workflow-run-toggle").click();
  await expect(stopped.locator('[data-testid="workflow-run-step"][data-outcome="stopped"]')).toHaveCount(1);
  await expect(stopped.getByTestId("workflow-run-cancel")).toHaveCount(0);

  // Anna starts it, and it goes on.
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId,
    clientId: randomUUID(),
  });
  await runsIn(editor, "succeeded", 1);
  await expect(history(bensPage).locator('[data-testid="message"]', { hasText: "Anna hat gefragt." })).toHaveCount(1);
  // The history filters by the new state.
  await editor.getByTestId("workflow-runs-filter").selectOption("stopped");
  await expect(editor.getByTestId("workflow-run")).toHaveCount(1);
  await expect(editor.getByTestId("workflow-run")).toHaveAttribute("data-state", "stopped");
});

test("a workflow brings a member into a private channel chosen in its form", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const requests = await createChannel(page, space, `anfragen-${randomUUID().slice(0, 8)}`, { private: true });
  const editor = await newWorkflow(page, "Einladen", "Pförtnerin");
  const add = await addStep(page, editor, "add_to_channel");
  // Whoever started the run unless changed; the channel is still to choose.
  await expect(add.getByTestId("add-who")).toHaveValue("variable:trigger.member");
  await expect(add.getByTestId("add-where")).toHaveValue("channel");
  await add.getByTestId("add-who").selectOption("member");
  await add.getByTestId("add-member").locator(`[data-testid="member-option"][data-member-id="${bensId}"]`).click();
  await add.getByTestId("add-channel").selectOption(requests.id);
  await expect(add.getByTestId("workflow-step-summary")).toContainText(`#${requests.name}`);
  // Publishing lets the bot into the private channel: its publisher belongs to it.
  await saveAndSwitchOn(page, editor, main);
  const workflowId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await expect(conversationLink(bensPage, requests.name)).toHaveCount(0);

  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId,
    clientId: randomUUID(),
  });
  // Ben is in the channel now: it appears in his sidebar without a reload.
  await expect(conversationLink(bensPage, requests.name)).toBeVisible();
  const done = await runsIn(editor, "succeeded", 1);
  await done.getByTestId("workflow-run-toggle").click();
  await expect(done.locator('[data-testid="workflow-run-step"][data-outcome="succeeded"]')).toHaveCount(1);
});
