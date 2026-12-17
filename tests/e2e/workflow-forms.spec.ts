import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { cancelAlert, confirmAlert, createSpace, openView, signUp } from "./support/app.ts";
import { type Conversation, call, history, mainChannel, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { mainInput } from "./support/interaction.ts";
import { newPerson } from "./support/keycloak.ts";

// Forms of workflows (docs/specification.md 3.7, 3.25): a form opens when a workflow starts, or behind the button of a
// message; the answers go on as variables, and the message shows who filled it in, never what.

interface Workflow {
  id: string;
  name: string;
}

type FieldType = "text" | "long_text" | "select" | "checkbox" | "date" | "member" | "channel";

function field(key: string, label: string, type: FieldType, extra: object = {}): object {
  return { key, label, type, ...extra };
}

function formStep(key: string, title: string, fields: object[], extra: object = {}): object {
  return { id: randomUUID(), type: "form", key, title, intro: "", fields, ...extra };
}

function sendStep(text: string): object {
  return { id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text };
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

/** The message of the history that carries this text. */
function messageWith(page: Page, text: string): Locator {
  return history(page).locator('[data-testid="message"]', { hasText: text });
}

function answer(dialog: Locator, key: string): Locator {
  return dialog.getByTestId(`form-answer-${key}-input`);
}

/** Chooses the workflow in the start menu of the composer. */
async function startFromComposer(page: Page, name: string): Promise<void> {
  await page.getByTestId("composer-workflows").click();
  await page.locator(`[data-testid="composer-workflow"][data-name=${JSON.stringify(name)}]`).click();
}

test("a workflow that begins with a form opens it at the start, checks it and goes on with the answers", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await runningWorkflow(page, main, "Reise", [
    formStep("trip", "Reiseantrag", [
      field("where", "Wohin", "text", { required: true, hint: "Stadt und Land" }),
      field("why", "Warum", "long_text"),
      field("class", "Klasse", "select", { options: ["Erste", "Zweite"], required: true }),
      field("rules", "Ich kenne die Reiserichtlinie", "checkbox", { required: true }),
      field("day", "Abreise", "date", { required: true }),
      field("deputy", "Vertretung", "member"),
      field("room", "Channel für Rückfragen", "channel"),
    ]),
    sendStep("{{steps.trip.member}} reist nach {{steps.trip.where}} ({{steps.trip.class}}) am {{steps.trip.day}}"),
  ]);
  await expect(page.getByTestId("composer-workflows")).toBeVisible();
  await startFromComposer(page, "Reise");

  const dialog = page.getByTestId("start-form-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Reiseantrag");
  const types: [string, FieldType][] = [
    ["where", "text"],
    ["why", "long_text"],
    ["class", "select"],
    ["rules", "checkbox"],
    ["day", "date"],
    ["deputy", "member"],
    ["room", "channel"],
  ];
  for (const [key, type] of types) {
    await expect(dialog.getByTestId(`form-answer-${key}`)).toHaveAttribute("data-type", type);
  }
  // The first field has focus, and the errors show only once the person tries to send.
  await expect(answer(dialog, "where")).toBeFocused();
  await expect(dialog.getByTestId("form-answer-where-input-error")).toHaveCount(0);
  await dialog.getByTestId("form-answers-submit").click();
  await expect(dialog.getByTestId("form-answer-where-input-error")).toHaveAttribute("data-code", "required");
  await expect(dialog.getByTestId("form-answer-rules-input-error")).toHaveAttribute("data-code", "required");
  await expect(dialog.getByTestId("form-answer-why-input-error")).toHaveCount(0);

  // With input in it, closing asks first; declined, the answers stay.
  await answer(dialog, "where").fill("Lissabon");
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await expect(answer(dialog, "where")).toHaveValue("Lissabon");

  await answer(dialog, "class").selectOption("Zweite");
  await answer(dialog, "rules").click();
  await answer(dialog, "day").fill("2026-12-24");
  await answer(dialog, "room").selectOption({ label: `#${main.name}` });
  await dialog.getByTestId("form-answers-submit").click();
  await expect(page.getByTestId("toast-workflow-started")).toBeVisible();
  await expect(dialog).toBeHidden();

  // The run went on with the answers: the next step wrote them, with whoever filled the form in.
  await expect(messageWith(page, "reist nach Lissabon (Zweite) am 2026-12-24")).toBeVisible();
});

test("the keyboard alone fills in a form at the start and sends it", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await runningWorkflow(page, main, "Feedback", [
    formStep("note", "Kurzes Feedback", [
      field("topic", "Thema", "text", { required: true }),
      field("ok", "Darf geteilt werden", "checkbox"),
      field("more", "Mehr dazu", "long_text"),
    ]),
    sendStep("Feedback zu {{steps.note.topic}}, teilen: {{steps.note.ok}}"),
  ]);

  // To the lightning backwards from the text field, then open its menu and choose with the keys.
  await expect(page.getByTestId("composer-workflows")).toBeVisible();
  await mainInput(page).focus();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? null);
  for (let step = 0; step < 10 && (await focused()) !== "composer-workflows"; step += 1) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(page.getByTestId("composer-workflows")).toBeFocused();
  await page.keyboard.press("Enter");
  const item = page.locator('[data-testid="composer-workflow"][data-name="Feedback"]');
  await expect(item).toBeVisible();
  for (let step = 0; step < 5 && !(await item.evaluate((element) => element === document.activeElement)); step += 1) {
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");

  const dialog = page.getByTestId("start-form-dialog");
  await expect(answer(dialog, "topic")).toBeFocused();
  await page.keyboard.type("Onboarding");
  await page.keyboard.press("Tab");
  await expect(answer(dialog, "ok")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(answer(dialog, "ok")).toHaveAttribute("data-state", "checked");
  await page.keyboard.press("Tab");
  await expect(answer(dialog, "more")).toBeFocused();
  await page.keyboard.type("Lief gut.");
  // Through "Cancel" to the button that sends.
  const submit = dialog.getByTestId("form-answers-submit");
  for (let step = 0; step < 4 && !(await submit.evaluate((element) => element === document.activeElement)); step += 1) {
    await page.keyboard.press("Tab");
  }
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("toast-workflow-started")).toBeVisible();
  await expect(messageWith(page, "Feedback zu Onboarding, teilen: yes")).toBeVisible();
});

test("a form in a message is filled in once: who sent it shows for everybody, and whoever has it open is told", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage, main } = await spaceWithTwo(page, newSession);
  const workflow = await runningWorkflow(page, main, "Umfrage", [
    sendStep("Die Umfrage beginnt"),
    formStep("poll", "Mittagessen", [field("dish", "Gericht", "text", { required: true })], {
      to: { kind: "run_channel" },
      buttonLabel: "Abstimmen",
    }),
    sendStep("Gewählt: {{steps.poll.dish}} von {{steps.poll.member}}"),
  ]);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });

  // Both see the message with its one button, under the label the step set.
  const annasMessage = messageWith(page, "Mittagessen");
  const bensMessage = messageWith(bensPage, "Mittagessen");
  await expect(annasMessage.getByTestId("message-buttons")).toHaveAttribute("data-kind", "form");
  await expect(bensMessage.getByTestId("message-button")).toHaveText("Abstimmen");

  // Anna opens the form first; Ben sends his before she sends hers.
  await annasMessage.getByTestId("message-button").click();
  const annasDialog = page.getByTestId("message-form-dialog");
  await expect(answer(annasDialog, "dish")).toBeVisible();
  await answer(annasDialog, "dish").fill("Suppe");

  await bensMessage.getByTestId("message-button").click();
  const bensDialog = bensPage.getByTestId("message-form-dialog");
  await answer(bensDialog, "dish").fill("Pasta");
  await bensDialog.getByTestId("form-answers-submit").click();
  await expect(bensPage.getByTestId("toast-form-sent")).toBeVisible();
  await expect(bensDialog).toBeHidden();

  // Anna's form takes nothing any more: her dialog says so and closes without asking about her answer.
  await expect(page.getByTestId("toast-form-closed")).toBeVisible();
  await expect(annasDialog).toBeHidden();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  // Everybody sees who filled it in, never the answer.
  for (const message of [annasMessage, bensMessage]) {
    const outcome = message.getByTestId("message-buttons-outcome");
    await expect(outcome).toHaveAttribute("data-state", "decided");
    await expect(outcome).toContainText(ben.name);
    await expect(outcome).not.toContainText("Pasta");
    await expect(message.getByTestId("message-button")).toHaveCount(0);
  }
  await expect(messageWith(page, "Gewählt: Pasta von")).toBeVisible();
});

test("the editor builds a form step, and the steps after it insert its answers by their type", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openView(page, "workflows");
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.getByTestId("workflow-name-input").fill("Anfrage");
  await dialog.getByTestId("workflow-bot-name-input").fill("Frager");
  await dialog.getByTestId("create-workflow-submit").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();

  // "Collect answers in a form" as the first step opens at the start: no destination, no button.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="form"]').click();
  const card = editor.getByTestId("workflow-step").first();
  await expect(card).toHaveAttribute("data-open", "true");
  const fields = card.getByTestId("form-step-fields");
  await expect(fields).toHaveAttribute("data-start", "true");
  await expect(card.getByTestId("step-key")).toHaveValue("form");
  await expect(card.getByTestId("form-button-label")).toHaveCount(0);
  await card.getByTestId("form-title").fill("Anfrage stellen");
  const rows = card.getByTestId("form-field");
  await expect(rows).toHaveCount(1);
  await rows.nth(0).getByTestId("form-field-label").fill("Thema");
  await rows.nth(0).getByTestId("form-field-key").fill("topic");

  // A second field, a select with its options, moves up through its menu; focus follows it.
  await card.getByTestId("form-field-add").click();
  await expect(rows).toHaveCount(2);
  await rows.nth(1).getByTestId("form-field-label").fill("Größe");
  await rows.nth(1).getByTestId("form-field-key").fill("size");
  await rows.nth(1).getByTestId("form-field-type").selectOption("select");
  const options = rows.nth(1).getByTestId("form-option-input");
  await expect(options).toHaveCount(2);
  await options.nth(0).fill("S");
  await options.nth(1).fill("M");
  await rows.nth(1).getByTestId("form-field-menu").click();
  await page.getByTestId("form-field-up").click();
  await expect(rows.nth(0).getByTestId("form-field-key")).toHaveValue("size");
  await expect(rows.nth(0).getByTestId("form-field-menu")).toBeFocused();

  // The step after it offers each answer with the type of its field, and who filled it in.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_message"]').click();
  const next = editor.getByTestId("workflow-step").nth(1);
  await next.getByTestId("step-insert-variable").click();
  await expect(page.locator('[data-testid="step-variable"][data-name="steps.form.size"]')).toHaveAttribute(
    "data-field-type",
    "select",
  );
  await expect(page.locator('[data-testid="step-variable"][data-name="steps.form.topic"]')).toHaveAttribute(
    "data-field-type",
    "text",
  );
  await expect(page.locator('[data-testid="step-variable"][data-name="steps.form.member"]')).toHaveAttribute(
    "data-type",
    "member",
  );
  await page.locator('[data-testid="step-variable"][data-name="steps.form.topic"]').click();
  await expect(next.getByTestId("step-text")).toHaveValue("{{steps.form.topic}}");

  // Moved behind the message, the form is sent as a message: it gets its destination and its button.
  await card.getByTestId("workflow-step-menu").click();
  await page.getByTestId("workflow-step-down").click();
  const moved = editor.getByTestId("workflow-step").nth(1);
  if ((await moved.getAttribute("data-open")) !== "true") {
    await moved.getByTestId("workflow-step-toggle").click();
  }
  await expect(moved.getByTestId("form-step-fields")).toHaveAttribute("data-start", "false");
  await expect(moved.getByTestId("form-button-label")).toBeVisible();
  await moved.getByTestId("workflow-step-menu").click();
  await page.getByTestId("workflow-step-up").click();

  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  await editor.getByTestId("workflow-publish").click();
  await expect(page.getByTestId("toast-workflow-published")).toBeVisible();

  const workflows = await call<{ items: { name: string; steps: object[] }[] }>(
    page,
    "GET",
    `/api/v1/spaces/${main.spaceId}/workflows`,
  );
  const saved = workflows.items.find((entry) => entry.name === "Anfrage");
  expect(saved?.steps[0]).toMatchObject({
    type: "form",
    key: "form",
    title: "Anfrage stellen",
    fields: [
      { key: "size", label: "Größe", type: "select", options: ["S", "M"], required: false },
      { key: "topic", label: "Thema", type: "text", required: false },
    ],
  });
});

test("the history names who filled in a form, and closing a dialog with answers in it asks first", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await runningWorkflow(page, main, "Meldung", [formStep("report", "Meldung", [field("what", "Was", "text")])]);
  await startFromComposer(page, "Meldung");
  const dialog = page.getByTestId("start-form-dialog");
  await answer(dialog, "what").fill("Drucker kaputt");
  // Closing asks; confirmed, the answers are gone and nothing started.
  await page.keyboard.press("Escape");
  await confirmAlert(page);
  await expect(dialog).toBeHidden();
  await startFromComposer(page, "Meldung");
  await expect(answer(dialog, "what")).toHaveValue("");
  await answer(dialog, "what").fill("Drucker kaputt");
  await dialog.getByTestId("form-answers-submit").click();
  await expect(page.getByTestId("toast-workflow-started")).toBeVisible();

  await openView(page, "workflows");
  await page.locator('[data-testid="workflow-row"][data-name="Meldung"]').getByTestId("workflow-link").click();
  const editor = page.getByTestId("workflow-editor");
  const run = editor.getByTestId("workflow-run");
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(run).toHaveAttribute("data-state", "succeeded", { timeout: 1000 });
  }).toPass();
  await run.getByTestId("workflow-run-toggle").click();
  await expect(run.getByTestId("workflow-run-step-member")).toBeVisible();
  await expect(run).not.toContainText("Drucker kaputt");
});
