import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { confirmAlert, createSpace, openView, signUp } from "./support/app.ts";
import {
  type Conversation,
  call,
  history,
  mainChannel,
  openConversation,
  ownMemberId,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { mainInput } from "./support/interaction.ts";
import { newPerson } from "./support/keycloak.ts";

// Buttons in a message and the workflow step that waits for a choice (docs/specification.md 3.7, 3.25): a run asks,
// the person named chooses, everybody sees the outcome without a reload, and the run goes on with it.

interface Workflow {
  id: string;
  name: string;
}

interface ButtonsStep {
  id: string;
  type: "send_buttons";
  key: string;
  to: { kind: string };
  text: string;
  buttons: { label: string; style: "plain" | "primary" | "danger" }[];
  choosers: { kind: "everyone" | "starter" | "members"; memberIds?: string[] };
}

function askStep(text: string, choosers: ButtonsStep["choosers"]): ButtonsStep {
  return {
    id: randomUUID(),
    type: "send_buttons",
    key: "decision",
    to: { kind: "run_channel" },
    text,
    buttons: [
      { label: "Approve", style: "primary" },
      { label: "Decline", style: "danger" },
    ],
    choosers,
  };
}

/** A workflow with these steps that starts by hand, published and switched on in the channel, as the page's person. */
async function runningWorkflow(page: Page, channel: Conversation, name: string, steps: object[]): Promise<Workflow> {
  const workflows = `/api/v1/spaces/${channel.spaceId}/workflows`;
  const workflow = await call<Workflow>(page, "POST", workflows, {
    name,
    trigger: { kind: "manual" },
    bot: { name: `Bot ${name}` },
    steps,
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${channel.id}`);
  return workflow;
}

async function startRun(page: Page, channel: Conversation, workflow: Workflow): Promise<void> {
  await call(page, "POST", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });
}

/** The message of the history that carries this text. */
function messageWith(page: Page, text: string): Locator {
  return history(page).locator('[data-testid="message"]', { hasText: text });
}

function button(message: Locator, label: string): Locator {
  return message.getByTestId("message-button").filter({ hasText: label });
}

/** Opens the editor of the workflow through the list. */
async function openEditor(page: Page, name: string): Promise<Locator> {
  await openView(page, "workflows");
  await page
    .locator(`[data-testid="workflow-row"][data-name=${JSON.stringify(name)}]`)
    .getByTestId("workflow-link")
    .click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  return editor;
}

test("a workflow asks, the person it names approves, and both see who chose without a reload", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const workflow = await runningWorkflow(page, main, "Urlaub", [
    askStep("Anna bittet um zwei Tage Urlaub", { kind: "members", memberIds: [bensId] }),
    {
      id: randomUUID(),
      type: "send_message",
      to: { kind: "run_channel" },
      text: "Entschieden: {{steps.decision.button}}",
    },
  ]);
  await startRun(page, main, workflow);

  // Anna may not choose: her buttons are disabled, and a line names who may.
  const annasRequest = messageWith(page, "Anna bittet um zwei Tage Urlaub");
  const annasButtons = annasRequest.getByTestId("message-buttons");
  await expect(annasButtons).toHaveAttribute("data-state", "open");
  await expect(annasButtons).toHaveAttribute("data-may-choose", "false");
  await expect(button(annasRequest, "Approve")).toBeDisabled();
  await expect(button(annasRequest, "Approve")).toHaveAttribute("data-style", "primary");
  await expect(button(annasRequest, "Decline")).toHaveAttribute("data-style", "danger");
  await expect(annasRequest.getByTestId("message-buttons-choosers")).toContainText(ben.name);

  // Ben may: he approves, and the line stands in place of the buttons for both, without a reload.
  const bensRequest = messageWith(bensPage, "Anna bittet um zwei Tage Urlaub");
  await expect(bensRequest.getByTestId("message-buttons")).toHaveAttribute("data-may-choose", "true");
  await expect(bensRequest.getByTestId("message-buttons-choosers")).toHaveCount(0);
  await button(bensRequest, "Approve").click();
  for (const request of [bensRequest, annasRequest]) {
    const outcome = request.getByTestId("message-buttons-outcome");
    await expect(outcome).toHaveAttribute("data-state", "decided");
    await expect(outcome).toContainText(ben.name);
    await expect(outcome).toContainText("Approve");
    await expect(request.getByTestId("message-button")).toHaveCount(0);
  }
  // Screen readers on Anna's page hear it: it changed while the message was shown.
  await expect(annasRequest.getByTestId("message-buttons-announcer")).toContainText("Approve");

  // The run went on with the choice.
  await expect(messageWith(page, "Entschieden: Approve")).toBeVisible();
  await expect(messageWith(bensPage, "Entschieden: Approve")).toBeVisible();
});

test("the keyboard alone chooses a button, and focus stays in the message", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const workflow = await runningWorkflow(page, main, "Freigabe", [
    askStep("Ist das Deployment bereit?", { kind: "everyone" }),
  ]);
  await startRun(page, main, workflow);
  const request = messageWith(page, "Ist das Deployment bereit?");
  await expect(button(request, "Approve")).toBeEnabled();

  // From the composer backwards through the page, as somebody with a keyboard goes, to the first button.
  await mainInput(page).focus();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null);
  for (let step = 0; step < 40 && (await focused()) !== "message-button"; step += 1) {
    await page.keyboard.press("Shift+Tab");
  }
  // The buttons are in the order of the message: Shift+Tab reaches the last first.
  await expect(button(request, "Decline")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(button(request, "Approve")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button(request, "Decline")).toBeFocused();
  await page.keyboard.press("Enter");

  const outcome = request.getByTestId("message-buttons-outcome");
  await expect(outcome).toHaveAttribute("data-state", "decided");
  await expect(outcome).toContainText("Decline");
  // The button gave way to the line: focus stays in the message instead of falling to the start of the page.
  await expect(request.getByTestId("message-buttons")).toBeFocused();
});

test("the history shows a waiting run with the way to its message, and cancelling it closes the buttons", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const workflow = await runningWorkflow(page, main, "Warten", [askStep("Wer übernimmt?", { kind: "everyone" })]);
  await startRun(page, main, workflow);
  const request = messageWith(page, "Wer übernimmt?");
  await expect(request.getByTestId("message-buttons")).toHaveAttribute("data-state", "open");

  let editor = await openEditor(page, "Warten");
  const run = editor.getByTestId("workflow-run");
  // No event keeps the history current: the run waits once its message is out and the engine has noted it.
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(run).toHaveAttribute("data-state", "waiting", { timeout: 1000 });
  }).toPass();
  await expect(run.getByTestId("workflow-run-waiting")).toBeVisible();

  // The link leads to the message in its channel.
  await run.getByTestId("workflow-run-message").click();
  await expect(page.getByTestId("conversation-name")).toHaveText(main.name);
  await expect(messageWith(page, "Wer übernimmt?").getByTestId("message-buttons")).toBeVisible();

  // Cancelled in the history, the run closes its buttons: the message shows them as no longer open.
  editor = await openEditor(page, "Warten");
  await expect(editor.getByTestId("workflow-run")).toHaveAttribute("data-state", "waiting");
  await editor.getByTestId("workflow-run-cancel").click();
  await confirmAlert(page);
  await expect(editor.getByTestId("workflow-run")).toHaveAttribute("data-state", "cancelled");
  await openConversation(page, main.name);
  await expect(messageWith(page, "Wer übernimmt?").getByTestId("message-buttons-outcome")).toHaveAttribute(
    "data-state",
    "closed",
  );
});

test("the editor builds a step with buttons, and the steps after it can insert what was chosen", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await openView(page, "workflows");
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.getByTestId("workflow-name-input").fill("Abstimmen");
  await dialog.getByTestId("workflow-bot-name-input").fill("Frager");
  await dialog.getByTestId("create-workflow-submit").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();

  // "Send a message with buttons": the key is proposed, one button is there to be named.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_buttons"]').click();
  const card = editor.getByTestId("workflow-step").first();
  await expect(card).toHaveAttribute("data-open", "true");
  await expect(card.getByTestId("step-key")).toHaveValue("choice");
  await card.getByTestId("step-text").fill("Release oder Hold?");
  const labels = card.getByTestId("step-button-label");
  await expect(labels).toHaveCount(1);
  await labels.nth(0).fill("Hold");
  await card.getByTestId("step-button-add").click();
  await labels.nth(1).fill("Release");
  await card.getByTestId("step-button-style").nth(1).selectOption("primary");
  // "Release" moves up through its menu; focus goes back to that menu at the new place.
  await card.getByTestId("step-button-menu").nth(1).click();
  await page.getByTestId("step-button-up").click();
  await expect(labels.nth(0)).toHaveValue("Release");
  await expect(card.getByTestId("step-button-menu").nth(0)).toBeFocused();
  await expect(card.getByTestId("step-button-style").nth(0)).toHaveValue("primary");

  // Only Ben chooses, for a day.
  await card.getByTestId("step-choosers-kind").selectOption("members");
  const members = card.getByTestId("step-choosers-members");
  await members.locator(`[data-testid="member-option"][data-member-id="${bensId}"]`).click();
  await expect(members.getByTestId("step-choosers-count")).toContainText("1");
  await card.getByTestId("step-expiry").selectOption("24");
  // A direct message goes to one person, who chooses: the question goes away.
  await card.getByTestId("step-destination").selectOption("member");
  await expect(card.getByTestId("step-choosers")).toHaveAttribute("data-direct", "true");
  await card.getByTestId("step-destination").selectOption("run_channel");
  await expect(card.getByTestId("step-choosers-kind")).toHaveValue("everyone");
  await card.getByTestId("step-choosers-kind").selectOption("members");
  await members.locator(`[data-testid="member-option"][data-member-id="${bensId}"]`).click();

  // The step after it offers what was chosen, and who chose.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_message"]').click();
  const next = editor.getByTestId("workflow-step").nth(1);
  await next.getByTestId("step-insert-variable").click();
  await expect(page.locator('[data-testid="step-variable"][data-name="steps.choice.button"]')).toHaveAttribute(
    "data-type",
    "text",
  );
  await expect(page.locator('[data-testid="step-variable"][data-name="steps.choice.member"]')).toHaveAttribute(
    "data-type",
    "member",
  );
  await page.locator('[data-testid="step-variable"][data-name="steps.choice.button"]').click();
  await expect(next.getByTestId("step-text")).toHaveValue("{{steps.choice.button}}");

  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  await editor.getByTestId("workflow-publish").click();
  await expect(page.getByTestId("toast-workflow-published")).toBeVisible();

  // What was saved is what the editor showed.
  const workflows = await call<{ items: { id: string; name: string; steps: ButtonsStep[] }[] }>(
    page,
    "GET",
    `/api/v1/spaces/${main.spaceId}/workflows`,
  );
  const saved = workflows.items.find((entry) => entry.name === "Abstimmen");
  expect(saved?.steps[0]).toMatchObject({
    type: "send_buttons",
    key: "choice",
    text: "Release oder Hold?",
    buttons: [
      { label: "Release", style: "primary" },
      { label: "Hold", style: "plain" },
    ],
    choosers: { kind: "members", memberIds: [bensId] },
    expiresInHours: 24,
  });
});
