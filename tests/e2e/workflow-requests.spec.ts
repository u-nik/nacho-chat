import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { confirmAlert, createSpace, openView, signUp } from "./support/app.ts";
import { type Conversation, call, history, mainChannel, openChannelMenu, openConversation } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// The workflow step that sends a signed web request (docs/specification.md 3.25): the editor builds it, the secret is
// shown once, the channel names the host it calls, and what the system answers fills the step after it. The local
// cluster's page server stands in for the system (dev/manifests/pages.yaml): /workflow/ticket answers every call with
// {"ticket":"T-42","status":"open"}.
const HOST = "nacho-pages.nacho.svc.cluster.local";
const TICKET = `http://${HOST}/workflow/ticket`;

/** The message of the history that carries this text. */
function messageWith(page: Page, text: string): Locator {
  return history(page).locator('[data-testid="message"]', { hasText: text });
}

async function startRun(page: Page, channel: Conversation, workflowId: string): Promise<void> {
  await call(page, "POST", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/workflow-runs`, {
    workflowId,
    clientId: randomUUID(),
  });
}

test("the editor builds a web request, shows its secret once, and the answer fills the next step", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openView(page, "workflows");
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.getByTestId("workflow-name-input").fill("Tickets");
  await dialog.getByTestId("workflow-bot-name-input").fill("Ticketer");
  await dialog.getByTestId("create-workflow-submit").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  await expect(editor.getByTestId("workflow-secret-section")).toHaveCount(0);

  // "Send a web request": the key is proposed; the call sends the name of the workflow and reads two answers.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="web_request"]').click();
  const card = editor.getByTestId("workflow-step").first();
  await expect(card).toHaveAttribute("data-open", "true");
  await expect(card.getByTestId("step-key")).toHaveValue("request");
  await card.getByTestId("step-url").fill(TICKET);
  await card.getByTestId("step-data-add").click();
  const row = card.getByTestId("step-data-row").first();
  await row.getByTestId("step-data-key").fill("summary");
  await row.getByTestId("step-data-insert-variable").click();
  await page.locator('[data-testid="step-data-variable"][data-name="workflow.name"]').click();
  await expect(row.getByTestId("step-data-text")).toHaveValue("{{workflow.name}}");
  await card.getByTestId("step-output-add").click();
  await card.getByTestId("step-output-name").nth(0).fill("ticket");
  await card.getByTestId("step-output-add").click();
  await card.getByTestId("step-output-name").nth(1).fill("status");
  // Until the first save, the workflow has no secret yet.
  await expect(editor.getByTestId("workflow-secret-none")).toBeVisible();

  // The step after it offers the answers of the call.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_message"]').click();
  const next = editor.getByTestId("workflow-step").nth(1);
  await next.getByTestId("step-insert-variable").click();
  const ticket = page.locator('[data-testid="step-variable"][data-name="steps.request.ticket"]');
  await expect(ticket).toContainText("ticket");
  await ticket.click();
  await next.getByTestId("step-text").fill("Ticket {{steps.request.ticket}} ({{steps.request.status}})");

  // The save that creates the secret shows it once; closing asks until it is copied or put aside.
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  const secretDialog = page.getByTestId("workflow-secret-dialog");
  await expect(secretDialog).toBeVisible();
  await expect(secretDialog.getByTestId("created-workflow-secret-value")).not.toHaveValue("");
  await secretDialog.getByTestId("created-workflow-secret-done").click();
  await expect(secretDialog).toBeHidden();
  await expect(editor.getByTestId("workflow-secret-reissue")).toBeVisible();
  await editor.getByTestId("workflow-publish").click();
  await expect(page.getByTestId("toast-workflow-published")).toBeVisible();

  // What was saved is what the editor showed, without the secret.
  const workflows = await call<{ items: { id: string; name: string; hasSecret: boolean; steps: object[] }[] }>(
    page,
    "GET",
    `/api/v1/spaces/${main.spaceId}/workflows`,
  );
  const saved = workflows.items.find((entry) => entry.name === "Tickets");
  expect(saved).toMatchObject({ hasSecret: true });
  expect(saved).not.toHaveProperty("secret");
  expect(saved?.steps[0]).toMatchObject({
    type: "web_request",
    key: "request",
    url: TICKET,
    data: [{ key: "summary", text: "{{workflow.name}}" }],
    outputs: ["ticket", "status"],
  });

  // The channel's "Workflows" names the host it calls.
  await openConversation(page, main.name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-workflows").click();
  const channelDialog = page.getByTestId("channel-workflows-dialog");
  await channelDialog.getByTestId("channel-workflow-choice").selectOption(saved?.id ?? "");
  await channelDialog.getByTestId("channel-workflow-activate").click();
  await confirmAlert(page);
  const listed = channelDialog.locator('[data-testid="channel-workflow"][data-name="Tickets"]');
  await expect(listed.getByTestId("channel-workflow-calls")).toContainText(HOST);
  await page.keyboard.press("Escape");
  await expect(channelDialog).toBeHidden();

  // A run calls the system and posts what it answered; the history notes the status of the answer.
  await startRun(page, main, saved?.id ?? "");
  await expect(messageWith(page, "Ticket T-42 (open)")).toBeVisible();
  await openView(page, "workflows");
  await page.locator('[data-testid="workflow-row"][data-name="Tickets"]').getByTestId("workflow-link").click();
  const runs = editor.getByTestId("workflow-run");
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(runs.first()).toHaveAttribute("data-state", "succeeded", { timeout: 1000 });
  }).toPass();
  await runs.first().getByTestId("workflow-run-toggle").click();
  await expect(runs.first().getByTestId("workflow-run-step-call")).toHaveAttribute("data-status", "200");
});
