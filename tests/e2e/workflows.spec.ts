import { randomUUID } from "node:crypto";
import type { Locator, Page, Route } from "@playwright/test";
import {
  cancelAlert,
  confirmAlert,
  createSpace,
  openSpaceMenu,
  openView,
  type SpaceSeed,
  signUp,
  spacePath,
} from "./support/app.ts";
import {
  type Conversation,
  call,
  createChannel,
  deleteChannel,
  expectConversation,
  mainChannel,
  openChannelMenu,
  openChannelTab,
  openConversation,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// Workflows in the web client (docs/specification.md 3.25): the list, the editor, switching on in a channel, the start
// from the composer and the history of runs.

interface Workflow {
  id: string;
  etag: string;
  name: string;
}

interface Step {
  id: string;
  type: "send_message";
  to?: { kind: string; conversationId?: string; memberId?: string; variable?: string };
  text?: string;
}

function step(to: Step["to"], text?: string): Step {
  return {
    id: randomUUID(),
    type: "send_message",
    ...(to === undefined ? {} : { to }),
    ...(text === undefined ? {} : { text }),
  };
}

function workflowsPath(spaceId: string): string {
  return `/api/v1/spaces/${spaceId}/workflows`;
}

/** Creates a draft as the person of the page, acting as a new bot. */
async function createWorkflow(page: Page, spaceId: string, name: string, steps: Step[]): Promise<Workflow> {
  return call<Workflow>(page, "POST", workflowsPath(spaceId), {
    name,
    trigger: { kind: "manual" },
    bot: { name: `Bot ${name}` },
    steps,
  });
}

/** Publishes the workflow and switches it on in the channel, as the person of the page. */
async function publishIn(page: Page, channel: Conversation, workflow: Workflow): Promise<void> {
  await call(page, "PUT", `${workflowsPath(channel.spaceId)}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflowsPath(channel.spaceId)}/${workflow.id}/channels/${channel.id}`);
}

/** Starts the workflow by hand in the channel, as the person of the page. */
async function startRun(page: Page, channel: Conversation, workflow: Workflow): Promise<void> {
  await call(page, "POST", `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}/workflow-runs`, {
    workflowId: workflow.id,
    clientId: randomUUID(),
  });
}

/** Anna alone in a new space; the page is in its main channel. */
async function spaceOfOne(page: Page): Promise<{ space: SpaceSeed; main: Conversation }> {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  return { space, main };
}

function workflowRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="workflow-row"][data-name=${JSON.stringify(name)}]`);
}

/** Opens the editor of the workflow through the list. */
async function openEditor(page: Page, name: string): Promise<Locator> {
  await openView(page, "workflows");
  await workflowRow(page, name).getByTestId("workflow-link").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  return editor;
}

function stepCard(scope: Page | Locator, id: string): Locator {
  return scope.locator(`[data-testid="workflow-step"][data-step-id="${id}"]`);
}

test("a workflow built in the editor, published and switched on, starts from a colleague's composer", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben is a member: without the space's setting, workflows are not his, neither the entry nor the page.
  await openSpaceMenu(bensPage);
  await expect(bensPage.getByTestId("nav-members")).toBeVisible();
  await expect(bensPage.getByTestId("nav-workflows")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  // Nothing is switched on in the channel yet: once the composer knows that, no lightning next to the paper clip.
  await expect(bensPage.getByTestId("composer")).toHaveAttribute("data-workflows", "settled");
  await expect(bensPage.getByTestId("composer-workflows")).toHaveCount(0);

  await openView(page, "workflows");
  await expect(page.getByTestId("workflows-empty")).toBeVisible();
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.getByTestId("workflow-name-input").fill("Hallo sagen");
  await dialog.getByTestId("workflow-bot-name-input").fill("Greeter");
  await dialog.getByTestId("create-workflow-submit").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(editor.getByTestId("workflow-state")).toHaveAttribute("data-state", "draft");
  await expect(editor.getByTestId("workflow-bot")).toContainText("Greeter");
  // The time zone is the browser's.
  await expect(editor.getByTestId("workflow-time-zone")).toHaveValue(
    await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  await editor.getByTestId("workflow-emoji").fill("👋");

  // A step that greets whoever starts the run: "Insert variable" writes the placeholder at the cursor.
  await editor.getByTestId("workflow-step-add").click();
  await page.locator('[data-testid="workflow-step-type"][data-type="send_message"]').click();
  const card = editor.getByTestId("workflow-step");
  await expect(card).toHaveAttribute("data-open", "true");
  await expect(card.getByTestId("step-destination")).toHaveValue("run_channel");
  const text = card.getByTestId("step-text");
  await text.fill("Hallo !");
  await text.press("ArrowLeft");
  await card.getByTestId("step-insert-variable").click();
  await expect(page.locator('[data-testid="step-variable"][data-name="trigger.member"]')).toHaveAttribute(
    "data-type",
    "member",
  );
  await page.locator('[data-testid="step-variable"][data-name="trigger.member"]').click();
  await expect(text).toHaveValue("Hallo {{trigger.member}}!");
  await expect(text).toBeFocused();
  await page.keyboard.type(" :)");
  await expect(text).toHaveValue("Hallo {{trigger.member}} :)!");

  // Publishing takes what is saved: it waits for the changes.
  await expect(editor.getByTestId("workflow-unsaved")).toBeVisible();
  await expect(editor.getByTestId("workflow-publish")).toBeDisabled();
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
  await expect(editor.getByTestId("workflow-unsaved")).toHaveCount(0);
  await editor.getByTestId("workflow-publish").click();
  await expect(page.getByTestId("toast-workflow-published")).toBeVisible();
  await expect(editor.getByTestId("workflow-state")).toHaveAttribute("data-state", "published");

  // Switched on in the main channel after the confirmation that the bot joins.
  await expect(editor.getByTestId("workflow-channels-empty")).toBeVisible();
  await editor.getByTestId("workflow-channel-choice").selectOption(main.id);
  await editor.getByTestId("workflow-channel-activate").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-workflow-activated")).toBeVisible();
  const activation = editor.locator(`[data-testid="workflow-channel"][data-conversation-id="${main.id}"]`);
  await expect(activation).toHaveAttribute("data-active", "true");
  await expect(activation).toHaveAttribute("data-name", main.name);

  // The list says so.
  await openView(page, "workflows");
  await expect(workflowRow(page, "Hallo sagen")).toHaveAttribute("data-state", "published");
  await expect(workflowRow(page, "Hallo sagen").getByTestId("workflow-details")).toContainText("1");

  // Ben's composer learns of it from the event; the channel's "Workflows" lists it for him, without managing it.
  await expect(bensPage.getByTestId("composer-workflows")).toBeVisible();
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-workflows").click();
  const channelDialog = bensPage.getByTestId("channel-dialog");
  const listed = channelDialog.locator('[data-testid="channel-workflow"][data-name="Hallo sagen"]');
  await expect(listed).toHaveAttribute("data-startable", "true");
  await expect(listed.getByTestId("channel-workflow-edit")).toHaveCount(0);
  await expect(listed.getByTestId("channel-workflow-deactivate")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(channelDialog).toBeHidden();

  await bensPage.getByTestId("composer-workflows").click();
  await bensPage.locator('[data-testid="composer-workflow"][data-name="Hallo sagen"]').click();
  await expect(bensPage.getByTestId("toast-workflow-started")).toBeVisible();
  // The bot's message with the workflow's label, mentioning Ben.
  const greeting = bensPage.locator('[data-testid="message"]', { hasText: ":)!" });
  await expect(greeting.getByTestId("message-author")).toHaveText("Greeter");
  await expect(greeting.getByTestId("bot-badge")).toBeVisible();
  await expect(greeting.getByTestId("message-label")).toHaveText("👋Hallo sagen");
  await expect(greeting.getByTestId("mention")).toHaveAttribute("data-own", "true");

  // The page itself stays closed to Ben, also at its address.
  await bensPage.goto(spacePath(space.slug, "workflows"));
  await expect(bensPage.getByTestId("workflows").getByTestId("no-access")).toBeVisible();
  await expect(bensPage.getByTestId("workflow-list")).toHaveCount(0);
});

test("publishing an incomplete workflow shows the error at the step", async ({ page, guard }) => {
  const { space, main } = await spaceOfOne(page);
  const channel = await createChannel(page, space, `ablauf-${randomUUID().slice(0, 8)}`);
  const first = step({ kind: "channel", conversationId: channel.id }, "In den anderen Channel");
  const second = step({ kind: "run_channel" });
  await createWorkflow(page, main.spaceId, "Halbfertig", [first, second]);
  const editor = await openEditor(page, "Halbfertig");

  // The second step has no text: the editor says so at the step before asking the server.
  await editor.getByTestId("workflow-publish").click();
  await expect(editor.getByTestId("workflow-publish-invalid")).toBeVisible();
  await expect(stepCard(editor, second.id)).toHaveAttribute("data-problem", "true");
  await expect(stepCard(editor, second.id).getByTestId("workflow-step-problem")).toBeVisible();
  await expect(stepCard(editor, first.id)).toHaveAttribute("data-problem", "false");
  await stepCard(editor, second.id).getByTestId("workflow-step-toggle").click();
  await expect(stepCard(editor, second.id).getByTestId("step-text-error")).toHaveAttribute("data-code", "required");
  // The error follows the input.
  await stepCard(editor, second.id).getByTestId("step-text").fill("Fertig");
  await expect(stepCard(editor, second.id).getByTestId("step-text-error")).toHaveCount(0);
  await expect(stepCard(editor, second.id)).toHaveAttribute("data-problem", "false");
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();

  // What only the server knows: the channel of the first step is gone. Its answer names the step by its path.
  // Anna's page has the channel in its list, asks for it and so learns that it no longer exists.
  guard.allowStatus(404, `/api/v1/spaces/${channel.spaceId}/conversations/${channel.id}`);
  await deleteChannel(page, channel);
  guard.allowStatus(400, new RegExp(`/workflows/[0-9a-f-]{36}/publication$`));
  await editor.getByTestId("workflow-publish").click();
  await expect(editor.getByTestId("workflow-publish-invalid")).toBeVisible();
  await expect(stepCard(editor, first.id)).toHaveAttribute("data-problem", "true");
  await stepCard(editor, first.id).getByTestId("workflow-step-toggle").click();
  await expect(stepCard(editor, first.id).getByTestId("step-channel-error")).toHaveAttribute("data-code", "invalid");
  await expect(editor.getByTestId("workflow-state")).toHaveAttribute("data-state", "draft");
});

test("two tabs save the same workflow: the second gets the conflict notice", async ({ page, guard }) => {
  const { main } = await spaceOfOne(page);
  await createWorkflow(page, main.spaceId, "Zweimal", [step({ kind: "run_channel" }, "Hallo")]);
  const editor = await openEditor(page, "Zweimal");
  const other = await page.context().newPage();
  await other.goto(page.url());
  const otherEditor = other.getByTestId("workflow-editor");
  await expect(otherEditor.getByTestId("workflow-form")).toBeVisible();

  await editor.getByTestId("workflow-description").fill("Aus dem ersten Tab");
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();

  guard.allowStatus(412, new RegExp(`/workflows/[0-9a-f-]{36}$`));
  await otherEditor.getByTestId("workflow-description").fill("Aus dem zweiten Tab");
  await otherEditor.getByTestId("workflow-save").click();
  await expect(otherEditor.getByTestId("conflict-notice")).toBeVisible();
  await expect(otherEditor.getByTestId("workflow-description")).toHaveValue("Aus dem zweiten Tab");
  // Whoever loads the new version sees what the first tab saved.
  await otherEditor.getByTestId("conflict-discard").click();
  await expect(otherEditor.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(otherEditor.getByTestId("workflow-description")).toHaveValue("Aus dem ersten Tab");
  await expect(otherEditor.getByTestId("workflow-unsaved")).toHaveCount(0);
  await other.close();
});

test("the history shows the runs, and a failed run says why", async ({ page }) => {
  const { main } = await spaceOfOne(page);
  const greeting = step({ kind: "run_channel" }, "Hallo {{trigger.member}}");
  const workflow = await createWorkflow(page, main.spaceId, "Ansage", [greeting]);
  await publishIn(page, main, workflow);
  await startRun(page, main, workflow);
  // The same step now addresses everybody, which the workflow may not: its next run fails.
  const path = `${workflowsPath(main.spaceId)}/${workflow.id}`;
  const current = await call<Workflow>(page, "GET", path);
  await call(
    page,
    "PUT",
    path,
    {
      name: "Ansage",
      description: "",
      emoji: "",
      timeZone: "UTC",
      trigger: { kind: "manual" },
      steps: [{ ...greeting, text: "<@channel> Achtung" }],
      mentionChannel: false,
    },
    current.etag,
  );
  await startRun(page, main, workflow);

  const editor = await openEditor(page, "Ansage");
  const runs = editor.getByTestId("workflow-run");
  // No event keeps the history current: "Refresh" loads it until both runs have ended.
  await expect(async () => {
    await editor.getByTestId("workflow-runs-refresh").click();
    await expect(runs).toHaveCount(2, { timeout: 1000 });
    await expect(runs.first()).toHaveAttribute("data-state", "failed", { timeout: 1000 });
    await expect(runs.nth(1)).toHaveAttribute("data-state", "succeeded", { timeout: 1000 });
  }).toPass();
  const failed = runs.first();
  await expect(failed.getByTestId("workflow-run-channel")).toHaveText(`#${main.name}`);
  await expect(failed.getByTestId("workflow-run-failure")).toHaveAttribute("data-failure", "mention_not_allowed");
  await expect(failed.getByTestId("workflow-run-failure")).toContainText("Schritt 1");
  await expect(failed.getByTestId("workflow-run-cancel")).toHaveCount(0);
  await failed.getByTestId("workflow-run-toggle").click();
  await expect(failed.getByTestId("workflow-run-step")).toHaveAttribute("data-outcome", "failed");
  await expect(failed.getByTestId("workflow-run-step-failure")).toHaveAttribute("data-failure", "mention_not_allowed");

  // The filter by state.
  await editor.getByTestId("workflow-runs-filter").selectOption("succeeded");
  await expect(editor.getByTestId("workflow-run-list")).toHaveAttribute("data-stale", "false");
  await expect(runs).toHaveCount(1);
  await expect(runs.first()).toHaveAttribute("data-state", "succeeded");
  await editor.getByTestId("workflow-runs-filter").selectOption("cancelled");
  await expect(editor.getByTestId("workflow-runs-empty")).toHaveAttribute("data-filtered", "true");
});

test("by keyboard alone a step is added, moved and removed, and focus returns to where it came from", async ({
  page,
}) => {
  const { main } = await spaceOfOne(page);
  const first = step({ kind: "run_channel" }, "Erster");
  const second = step({ kind: "run_channel" }, "Zweiter");
  await createWorkflow(page, main.spaceId, "Tastatur", [first, second]);
  const editor = await openEditor(page, "Tastatur");
  const steps = editor.getByTestId("workflow-step");
  const menuOf = (id: string) => stepCard(editor, id).getByTestId("workflow-step-menu");

  // Add: the menu of kinds, then focus back on "Add step"; the new step is open at the end.
  const add = editor.getByTestId("workflow-step-add");
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("workflow-step-add-content")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(steps).toHaveCount(3);
  await expect(add).toBeFocused();
  await expect(steps.nth(2)).toHaveAttribute("data-open", "true");
  const added = (await steps.nth(2).getAttribute("data-step-id")) ?? "";

  // Move up: the step goes one place up, and focus stays on its menu.
  await menuOf(added).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("workflow-step-menu-content")).toBeVisible();
  await expect(page.getByTestId("workflow-step-up")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(steps.nth(1)).toHaveAttribute("data-step-id", added);
  await expect(menuOf(added)).toBeFocused();

  // Remove, after the confirmation: focus goes to the menu of the step now in its place.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("workflow-step-menu-content")).toBeVisible();
  await page.keyboard.press("End");
  await expect(page.getByTestId("workflow-step-remove")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("alert-cancel")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("alert-confirm")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(1)).toHaveAttribute("data-step-id", second.id);
  await expect(menuOf(second.id)).toBeFocused();
  // The steps are as saved again: nothing is left to save.
  await expect(editor.getByTestId("workflow-unsaved")).toHaveCount(0);
  await expect(editor.getByTestId("workflow-save")).toBeDisabled();
});

test("whoever manages workflows switches one on and off in the channel, makes it a draft and removes it", async ({
  page,
}) => {
  const { space, main } = await spaceOfOne(page);
  const other = await createChannel(page, space, `nebenbei-${randomUUID().slice(0, 8)}`);
  const workflow = await createWorkflow(page, main.spaceId, "Morgenrunde", [
    step({ kind: "run_channel" }, "Guten Morgen"),
  ]);
  // Published and switched on in the other channel: nothing of it in the main channel yet.
  await publishIn(page, other, workflow);
  await openConversation(page, main.name);
  await expect(page.getByTestId("composer")).toHaveAttribute("data-workflows", "settled");
  await expect(page.getByTestId("composer-workflows")).toHaveCount(0);

  // The channel's "Workflows" offers the Space's published workflows to the manager; switching on asks first.
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-workflows").click();
  const dialog = page.getByTestId("channel-dialog");
  const listed = dialog.locator(`[data-testid="channel-workflow"][data-workflow-id="${workflow.id}"]`);
  const activate = async () => {
    await dialog.getByTestId("channel-workflow-choice").selectOption(workflow.id);
    await dialog.getByTestId("channel-workflow-activate").click();
    await confirmAlert(page);
    await expect(listed).toBeVisible();
  };
  await expect(dialog.getByTestId("channel-workflows-empty")).toBeVisible();
  await activate();
  await expect(page.getByTestId("toast-workflow-activated")).toBeVisible();
  await expect(listed).toHaveAttribute("data-startable", "true");
  await expect(dialog.getByTestId("channel-workflows-none-left")).toBeVisible();
  await expect(page.getByTestId("composer-workflows")).toBeVisible();
  // Switched off, it leaves the list and the composer.
  await listed.getByTestId("channel-workflow-deactivate").click();
  await expect(page.getByTestId("toast-workflow-deactivated")).toBeVisible();
  await expect(dialog.getByTestId("channel-workflows-empty")).toBeVisible();
  await expect(page.getByTestId("composer-workflows")).toHaveCount(0);
  // On once more; "Edit" leads to the editor, which lists both channels. Input on another tab would be lost with the
  // page: it asks first.
  await activate();
  await openChannelTab(page, "info");
  await page.getByTestId("channel-settings-topic").fill("Noch nicht gespeichert");
  await openChannelTab(page, "workflows");
  await listed.getByTestId("channel-workflow-edit").click();
  await cancelAlert(page);
  await expect(dialog).toBeVisible();
  await listed.getByTestId("channel-workflow-edit").click();
  await confirmAlert(page);
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  await expect(editor.getByTestId("workflow-channel")).toHaveCount(2);

  // "Make a draft": the badge says so, the activations no longer run, and the channel no longer offers it.
  await editor.getByTestId("workflow-unpublish").click();
  await expect(page.getByTestId("toast-workflow-unpublished")).toBeVisible();
  await expect(editor.getByTestId("workflow-state")).toHaveAttribute("data-state", "draft");
  await expect(editor.getByTestId("workflow-publish")).toBeEnabled();
  const here = editor.locator(`[data-testid="workflow-channel"][data-conversation-id="${main.id}"]`);
  await expect(here).toHaveAttribute("data-active", "false");
  await expect(here.getByTestId("workflow-channel-reason")).toHaveAttribute("data-reason", "draft");
  await openConversation(page, main.name);
  await expect(page.getByTestId("composer")).toHaveAttribute("data-workflows", "settled");
  await expect(page.getByTestId("composer-workflows")).toHaveCount(0);

  // In the editor it is switched off in the other channel, then removed: the confirmation names the one channel left.
  // Input that was not saved goes with the workflow: leaving asks nothing, and the list shows nothing afterwards.
  const again = await openEditor(page, "Morgenrunde");
  const elsewhere = again.locator(`[data-testid="workflow-channel"][data-conversation-id="${other.id}"]`);
  await elsewhere.getByTestId("workflow-channel-deactivate").click();
  await expect(page.getByTestId("toast-workflow-deactivated").last()).toBeVisible();
  await expect(elsewhere).toHaveCount(0);
  await expect(again.getByTestId("workflow-channel")).toHaveCount(1);
  await again.getByTestId("workflow-description").fill("Wird nicht mehr gespeichert");
  await expect(again.getByTestId("workflow-unsaved")).toBeVisible();
  await again.getByTestId("workflow-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("1 Channel");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-workflow-removed")).toBeVisible();
  await expect(page.getByTestId("workflows-empty")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
});

test("if the channel's workflows cannot be loaded, the lightning says so and loads them again", async ({
  page,
  guard,
}) => {
  const { main } = await spaceOfOne(page);
  const workflow = await createWorkflow(page, main.spaceId, "Ansage", [step({ kind: "run_channel" }, "Hallo")]);
  await publishIn(page, main, workflow);
  // The channel's list fails, also on every retry of the query.
  const path = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/workflows`;
  guard.allowStatus(500, path);
  const failing = `**${path}`;
  await page.route(failing, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ code: "internal", error: "Kaputt", requestId: "e2e" }),
    }),
  );
  await page.reload();
  await expectConversation(page, main.name);
  const lightning = page.getByTestId("composer-workflows");
  await lightning.click();
  await expect(page.getByTestId("composer-workflows-error")).toHaveAttribute("data-code", "internal");
  await expect(page.getByTestId("composer-workflow")).toHaveCount(0);
  // Once the list answers again, "Try again" brings it, and work goes on in the field.
  await page.unroute(failing);
  await page.getByTestId("composer-workflows-retry").click();
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await lightning.click();
  await expect(page.locator('[data-testid="composer-workflow"][data-name="Ansage"]')).toBeVisible();
  await expect(page.getByTestId("composer-workflows-error")).toHaveCount(0);
});

test("a workflow above a limit of today opens whole, and saving it says what has to change", async ({ page }) => {
  const { main } = await spaceOfOne(page);
  const greeting = step({ kind: "run_channel" }, "Hallo");
  const workflow = await createWorkflow(page, main.spaceId, "Von früher", [greeting]);
  await publishIn(page, main, workflow);
  // As a release with a higher limit stored it: a text longer than a message may be today.
  const long = "a".repeat(10_001);
  const path = `${workflowsPath(main.spaceId)}/${workflow.id}`;
  const stored = async (route: Route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), steps: [{ ...greeting, text: long }] } });
  };
  await page.route(`**${path}`, stored);
  const editor = await openEditor(page, "Von früher");
  await expect(editor.getByTestId("workflow-state")).toHaveAttribute("data-state", "published");

  await editor.getByTestId("workflow-description").fill("Neu beschrieben");
  await editor.getByTestId("workflow-save").click();
  await expect(editor.getByTestId("workflow-invalid")).toBeVisible();
  await expect(stepCard(editor, greeting.id)).toHaveAttribute("data-problem", "true");
  await stepCard(editor, greeting.id).getByTestId("workflow-step-toggle").click();
  await expect(stepCard(editor, greeting.id).getByTestId("step-text-error")).toHaveAttribute("data-code", "too_long");
  await expect(stepCard(editor, greeting.id).getByTestId("step-text")).toHaveValue(long);
  // Shorter, it saves.
  await stepCard(editor, greeting.id).getByTestId("step-text").fill("Hallo zusammen");
  await expect(stepCard(editor, greeting.id)).toHaveAttribute("data-problem", "false");
  await page.unroute(`**${path}`, stored);
  await editor.getByTestId("workflow-save").click();
  await expect(page.getByTestId("toast-workflow-saved")).toBeVisible();
});

test("a workflow a newer version saved says so, keeps what it holds and is not edited here", async ({ page }) => {
  const { main } = await spaceOfOne(page);
  const direct = step({ kind: "variable", variable: "trigger.member" }, "Hallo");
  const workflow = await createWorkflow(page, main.spaceId, "Von morgen", [direct]);
  await publishIn(page, main, workflow);
  await startRun(page, main, workflow);
  // As the server shows a workflow with a step it does not know itself, after going back a release.
  const later = <W extends object>(shown: W & { steps?: unknown[] }) => ({
    ...shown,
    inactiveReason: "newer_version",
    steps: [
      { id: randomUUID(), type: "loop", steps: [step({ kind: "run_channel" }, "Noch einmal")] },
      ...(shown.steps ?? []),
    ],
  });
  const path = `${workflowsPath(main.spaceId)}/${workflow.id}`;
  await page.route(`**${workflowsPath(main.spaceId)}*`, async (route) => {
    const response = await route.fetch();
    const list = await response.json();
    return route.fulfill({ response, json: { ...list, items: list.items.map(later) } });
  });
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    const response = await route.fetch();
    return route.fulfill({ response, json: later(await response.json()) });
  });

  await openView(page, "workflows");
  const row = workflowRow(page, "Von morgen");
  await expect(row).toHaveAttribute("data-state", "inactive");
  await expect(row.getByTestId("workflow-reason")).toHaveAttribute("data-reason", "newer_version");
  await row.getByTestId("workflow-link").click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-inactive").locator("[data-reason]")).toHaveAttribute(
    "data-reason",
    "newer_version",
  );
  await expect(editor.getByTestId("workflow-not-editable")).toBeVisible();
  await expect(editor.getByTestId("workflow-form")).toHaveCount(0);
  await expect(editor.getByTestId("workflow-publish")).toHaveCount(0);
  // What does not touch the steps stays: where it is on, its history, making it a draft and removing it.
  await expect(editor.getByTestId("workflow-channel")).toHaveAttribute("data-conversation-id", main.id);
  await editor.getByTestId("workflow-run-toggle").click();
  await expect(
    editor.getByTestId("workflow-run-steps").or(editor.getByTestId("workflow-run-steps-empty")),
  ).toBeVisible();
  await expect(editor.getByTestId("workflow-unpublish")).toBeEnabled();
  await editor.getByTestId("workflow-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-workflow-removed")).toBeVisible();
});
