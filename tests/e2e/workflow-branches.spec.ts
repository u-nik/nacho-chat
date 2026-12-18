import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { confirmAlert, createSpace, openView, signUp } from "./support/app.ts";
import { type Conversation, call, history, mainChannel, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// The step that takes one of several ways (docs/specification.md 3.25): built in the editor as "buttons, then one branch
// per button", a run goes each way by the button chosen and the history says which; a step moves into a branch and back
// by the keyboard alone, and one moved away from a variable it uses is marked at once.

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

/** Adds a step of this type to a list (the region of the list) and returns its card, open. */
async function addStep(page: Page, list: Locator, type: string): Promise<Locator> {
  await list.getByTestId("workflow-step-add").last().click();
  await page.locator(`[data-testid="workflow-step-type"][data-type="${type}"]`).click();
  const card = list.locator(`[data-testid="workflow-step"][data-type="${type}"]`).last();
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

/** The runs of the editor's history in this state, once a refresh shows them: nothing keeps the history current. */
async function runsIn(editor: Locator, state: string, count: number): Promise<Locator> {
  const runs = editor.locator(`[data-testid="workflow-run"][data-state="${state}"]`);
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(runs).toHaveCount(count, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return runs;
}

function messageWith(page: Page, text: string): Locator {
  return history(page).locator('[data-testid="message"]', { hasText: text });
}

/** The section of a branch of a step branch, by its place. */
function branchAt(step: Locator, index: number): Locator {
  return step.locator(`[data-testid="branch"][data-index="${index}"]`);
}

/** Fills in a branch: its name and its one comparison, the chosen button equal to a label. */
async function namedForButton(branch: Locator, name: string, label: string): Promise<void> {
  await branch.getByTestId("branch-name").fill(name);
  const row = branch.getByTestId("condition").first();
  await row.getByTestId("condition-variable").selectOption("steps.choice.button");
  await expect(row.getByTestId("condition-operator")).toHaveValue("equals");
  await row.getByTestId("condition-value").fill(label);
  await expect(branch.getByTestId("branch-heading")).toHaveText(name);
  await expect(branch.getByTestId("branch-summary")).toContainText(`„${label}“`);
}

test("buttons, then one branch per button: each choice takes its way, and the history says which", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const editor = await newWorkflow(page, "Freigabe", "Freigeber");
  const steps = editor.getByTestId("workflow-steps");

  const ask = await addStep(page, steps, "send_buttons");
  await ask.getByTestId("step-text").fill("Darf ich deployen?");
  const labels = ask.getByTestId("step-button-label");
  await labels.nth(0).fill("Approve");
  await ask.getByTestId("step-button-add").click();
  await labels.nth(1).fill("Decline");

  // "Branch" starts with two branches and an empty "Otherwise", each list with its own "Add step".
  const split = await addStep(page, steps, "branch");
  await expect(split.getByTestId("branch")).toHaveCount(2);
  await expect(split.getByTestId("branch-heading").first()).toHaveText("Zweig 1");
  await namedForButton(branchAt(split, 0), "Approved", "Approve");
  await namedForButton(branchAt(split, 1), "Declined", "Decline");
  const approved = await addStep(page, branchAt(split, 0), "send_message");
  await expect(approved).toHaveAttribute("data-level", "1");
  // Inside the branch, the step after the buttons offers what was chosen.
  await approved.getByTestId("step-insert-variable").click();
  await page.locator('[data-testid="step-variable"][data-name="steps.choice.member"]').click();
  await approved.getByTestId("step-text").press("End");
  await approved.getByTestId("step-text").pressSequentially(" hat freigegeben.");
  const declined = await addStep(page, branchAt(split, 1), "send_message");
  await declined.getByTestId("step-text").fill("Abgelehnt, kein Deployment.");
  // A third branch comes and goes again, after a confirmation.
  await split.getByTestId("branch-add").click();
  await expect(split.getByTestId("branch")).toHaveCount(3);
  await expect(branchAt(split, 2).getByTestId("branch-menu")).toBeFocused();
  await branchAt(split, 2).getByTestId("branch-menu").click();
  await page.getByTestId("branch-remove").click();
  await confirmAlert(page);
  await expect(split.getByTestId("branch")).toHaveCount(2);
  await expect(split.getByTestId("workflow-step-summary").first()).toContainText("2");
  await saveAndSwitchOn(page, editor, main);
  const workflowId = new URL(page.url()).pathname.split("/").at(-1) ?? "";

  const start = () =>
    call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
      workflowId,
      clientId: randomUUID(),
    });
  const choose = async (label: string) => {
    const request = messageWith(bensPage, "Darf ich deployen?").last();
    await expect(request.getByTestId("message-buttons")).toHaveAttribute("data-state", "open");
    await request.getByTestId("message-button").filter({ hasText: label }).click();
    await expect(request.getByTestId("message-buttons-outcome")).toHaveAttribute("data-state", "decided");
  };

  // Ben approves: the run takes "Approved".
  await start();
  await choose("Approve");
  await expect(messageWith(bensPage, "hat freigegeben.")).toHaveCount(1);
  await runsIn(editor, "succeeded", 1);
  // Ben declines the next one: the run takes "Declined", and "Approved" sends nothing more.
  await start();
  await choose("Decline");
  await expect(messageWith(bensPage, "Abgelehnt, kein Deployment.")).toHaveCount(1);
  const runs = await runsIn(editor, "succeeded", 2);
  await expect(messageWith(bensPage, "hat freigegeben.")).toHaveCount(1);

  // The history, newest first, says which way each run took, and names the step inside by its branch.
  const latest = runs.nth(0);
  await latest.getByTestId("workflow-run-toggle").click();
  await expect(latest.getByTestId("workflow-run-step")).toHaveCount(3);
  await expect(latest.getByTestId("workflow-run-step-branch")).toHaveText("Hat „Declined“ genommen");
  await expect(latest.getByTestId("workflow-run-step").nth(1)).toHaveAttribute("data-branch", "1");
  await expect(latest.getByTestId("workflow-run-step").nth(2)).toContainText("Schritt 1 in „Declined“");
  const earlier = runs.nth(1);
  await earlier.getByTestId("workflow-run-toggle").click();
  await expect(earlier.getByTestId("workflow-run-step-branch")).toHaveText("Hat „Approved“ genommen");
  await expect(earlier.getByTestId("workflow-run-step").nth(2)).toContainText("Schritt 1 in „Approved“");
});

/** Waits until a menu has finished opening: at the end of its animation it puts focus on its first item once more. */
async function opened(menu: Locator): Promise<void> {
  await expect(menu).toBeVisible();
  await menu.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
}

/** Opens the menu of a card by the keyboard and chooses the target of "Move to …" at this place in its list. */
async function moveByKeyboard(page: Page, card: Locator, kind: string): Promise<void> {
  // The pointer rests outside the window: a menu that opens under it would take the highlight from the keyboard.
  await page.mouse.move(0, 0);
  const menu = card.getByTestId("workflow-step-menu").first();
  await menu.focus();
  await page.keyboard.press("Enter");
  const content = page.getByTestId("workflow-step-menu-content");
  await opened(content);
  // Focus starts on the first item it can take; the arrows go on item by item to "Move to …", each move awaited.
  const items = content.locator('[role="menuitem"]:not([data-disabled])');
  const ids = await items.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
  const moveTo = page.getByTestId("workflow-step-move-to");
  await expect(items.first()).toBeFocused();
  for (let step = 1; step <= ids.indexOf("workflow-step-move-to"); step += 1) {
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(step)).toBeFocused();
  }
  await expect(moveTo).toBeFocused();
  // The menu marks the item it moved to once it has taken focus; only then does the right arrow open the submenu.
  await expect(moveTo).toHaveAttribute("data-highlighted", "");
  await page.keyboard.press("ArrowRight");
  const targets = page.getByTestId("workflow-step-move-target");
  await opened(page.getByTestId("workflow-step-move-targets"));
  await expect(targets.first()).toBeFocused();
  const kinds = await targets.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-kind")));
  const at = kinds.indexOf(kind);
  expect(at).toBeGreaterThanOrEqual(0);
  for (let step = 1; step <= at; step += 1) {
    await page.keyboard.press("ArrowDown");
    await expect(targets.nth(step)).toBeFocused();
  }
  await page.keyboard.press("Enter");
}

test("a step moves into a branch and back by the keyboard, and one moved away from its variable is marked at once", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const ask = {
    id: randomUUID(),
    type: "send_buttons",
    key: "frage",
    to: { kind: "run_channel" },
    text: "Ja oder nein?",
    buttons: [{ label: "Ja", style: "primary" }],
  };
  const answer = {
    id: randomUUID(),
    type: "send_message",
    to: { kind: "run_channel" },
    text: "Antwort: {{steps.frage.button}}",
  };
  const hello = { id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text: "Hallo" };
  const always = [{ variable: "workflow.name", operator: "is_not_empty" }];
  const ways = {
    id: randomUUID(),
    type: "branch",
    branches: [
      { name: "Ja", conditions: always, steps: [ask, answer] },
      { name: "Nein", conditions: always, steps: [] },
    ],
    otherwise: [],
  };
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/workflows`, {
    name: "Umzug",
    trigger: { kind: "manual" },
    bot: { name: "Möbelpacker" },
    steps: [hello, ways],
  });
  await openView(page, "workflows");
  await page.locator('[data-testid="workflow-row"][data-name="Umzug"]').getByTestId("workflow-link").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  const card = (id: string) => editor.locator(`[data-testid="workflow-step"][data-step-id="${id}"]`);

  // "Hallo" goes into "Ja" of the step branch after it: the branch opens, and focus stays on its menu.
  await moveByKeyboard(page, card(hello.id), "branch");
  await expect(card(hello.id)).toHaveAttribute("data-level", "1");
  await expect(card(hello.id).getByTestId("workflow-step-menu")).toBeFocused();
  await expect(editor.locator('[data-testid="workflow-step"][data-level="0"]')).toHaveCount(1);
  // And out again, right behind the step branch.
  await moveByKeyboard(page, card(hello.id), "around");
  await expect(card(hello.id)).toHaveAttribute("data-level", "0");
  await expect(card(hello.id)).toHaveAttribute("data-index", "1");
  await expect(card(hello.id).getByTestId("workflow-step-menu")).toBeFocused();

  // The answer leaves the branch whose buttons it names: it is marked at once with what it uses, before publishing.
  await expect(card(answer.id)).toHaveAttribute("data-problem", "false");
  await moveByKeyboard(page, card(answer.id), "around");
  await expect(card(answer.id)).toHaveAttribute("data-level", "0");
  await expect(card(answer.id)).toHaveAttribute("data-problem", "true");
  await expect(card(answer.id).getByTestId("workflow-step-misplaced")).toContainText("Gewählter Button (frage)");
  // Back into "Ja", behind the buttons, it has what it uses again.
  await moveByKeyboard(page, card(answer.id), "branch");
  await expect(card(answer.id)).toHaveAttribute("data-level", "1");
  await expect(card(answer.id)).toHaveAttribute("data-index", "1");
  await expect(card(answer.id)).toHaveAttribute("data-problem", "false");
  // Above the buttons in its own list it is marked again, and so is the step branch that holds it, also closed.
  await card(answer.id).getByTestId("workflow-step-menu").click();
  await page.getByTestId("workflow-step-up").click();
  await expect(card(answer.id)).toHaveAttribute("data-problem", "true");
  await card(ways.id).getByTestId("workflow-step-toggle").first().click();
  await expect(card(ways.id)).toHaveAttribute("data-open", "false");
  await expect(card(ways.id)).toHaveAttribute("data-problem", "true");
  await card(ways.id).getByTestId("workflow-step-toggle").first().click();
  await card(answer.id).getByTestId("workflow-step-menu").click();
  await page.getByTestId("workflow-step-down").click();
  await expect(card(answer.id)).toHaveAttribute("data-problem", "false");
  await expect(card(ways.id)).toHaveAttribute("data-problem", "false");
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
});

test("a run stopped in a branch inside a branch names both, as the run took them once its steps are open", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const always = [{ variable: "workflow.name", operator: "is_not_empty" }];
  const stop = {
    id: randomUUID(),
    type: "condition",
    conditions: [{ variable: "workflow.name", operator: "equals", value: "nie" }],
  };
  const outerId = randomUUID();
  const innerId = randomUUID();
  const named = (outerName: string, innerName: string) => [
    {
      id: outerId,
      type: "branch",
      branches: [
        {
          name: outerName,
          conditions: always,
          steps: [
            {
              id: innerId,
              type: "branch",
              branches: [
                { name: innerName, conditions: always, steps: [stop] },
                { name: "Daneben", conditions: always, steps: [] },
              ],
              otherwise: [],
            },
          ],
        },
        { name: "Zweiter", conditions: always, steps: [] },
      ],
      otherwise: [],
    },
  ];
  const path = `/api/v1/spaces/${main.spaceId}/workflows`;
  const workflow = await call<{ id: string }>(page, "POST", path, {
    name: "Verschachtelt",
    trigger: { kind: "manual" },
    bot: { name: "Weichenwärter" },
    steps: named("Außen", "Innen"),
  });
  await call(page, "PUT", `${path}/${workflow.id}/publication`);
  await call(page, "PUT", `${path}/${workflow.id}/channels/${main.id}`);
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });
  // Both branches are renamed after the run took them.
  const current = await call<{ etag: string }>(page, "GET", `${path}/${workflow.id}`);
  await call(
    page,
    "PUT",
    `${path}/${workflow.id}`,
    {
      name: "Verschachtelt",
      description: "",
      emoji: "",
      timeZone: "UTC",
      trigger: { kind: "manual" },
      steps: named("Umbenannt", "Neu"),
      mentionChannel: false,
    },
    current.etag,
  );

  await openView(page, "workflows");
  await page.locator('[data-testid="workflow-row"][data-name="Verschachtelt"]').getByTestId("workflow-link").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  const stopped = await runsIn(editor, "stopped", 1);
  // The line names the step by both branches, as the workflow has them now; the run's steps are not loaded yet.
  const line = stopped.getByTestId("workflow-run-stopped");
  await expect(line).toContainText("Schritt 1 in „Neu“ in „Umbenannt“");
  // Opened, the steps and the line name them as the run took them.
  await stopped.getByTestId("workflow-run-toggle").click();
  await expect(stopped.locator(`[data-testid="workflow-run-step"][data-step-id="${stop.id}"]`)).toContainText(
    "Schritt 1 in „Innen“ in „Außen“",
  );
  await expect(stopped.locator(`[data-testid="workflow-run-step"][data-step-id="${outerId}"]`)).toContainText(
    "„Außen“",
  );
  await expect(line).toContainText("Schritt 1 in „Innen“ in „Außen“");
  // Closed again, the line keeps what it read.
  await stopped.getByTestId("workflow-run-toggle").click();
  await expect(line).toContainText("Schritt 1 in „Innen“ in „Außen“");
});
