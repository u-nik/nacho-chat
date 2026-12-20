import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { confirmAlert, createSpace, holdResponses, openView, type SpaceSeed, signUp } from "./support/app.ts";
import { type Conversation, call, createChannel, mainChannel, openConversation, postMessages } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// Templates, copies, export and import of workflows (docs/specification.md 3.25): "New workflow" from a template, whose
// gap the editor marks and focuses; "Duplicate" and "Export" in the editor's menu; and a file of one Space imported into
// another, which shows what it does and every host it calls before the draft is created.

/** Anna alone in a new space; the page is in its main channel. */
async function spaceOfOne(page: Page): Promise<{ space: SpaceSeed; main: Conversation }> {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  return { space, main };
}

/** Opens "New workflow" from the list and chooses where it starts. */
async function newWorkflowFrom(page: Page, way: "template" | "file"): Promise<Locator> {
  await openView(page, "workflows");
  await page.getByTestId("workflow-create").click();
  const dialog = page.getByTestId("create-workflow-dialog");
  await dialog.locator(`[data-testid="workflow-way"][data-way="${way}"]`).click();
  await expect(dialog.getByTestId("create-workflow-form")).toHaveAttribute("data-way", way);
  return dialog;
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

test("a template becomes a draft whose gap the editor marks, and once it is chosen it publishes and runs", async ({
  page,
}) => {
  const { space, main } = await spaceOfOne(page);
  const collection = await createChannel(page, space, `sammlung-${randomUUID().slice(0, 8)}`);

  const dialog = await newWorkflowFrom(page, "template");
  // Without a template chosen, "Create" says so at the cards.
  await dialog.getByTestId("create-workflow-submit").click();
  await expect(dialog.getByTestId("workflow-templates-error")).toBeVisible();
  // The cards are in the language of the account, each with what starts it.
  const card = dialog.locator('[data-testid="workflow-template"][data-key="collect-with-a-reaction"]');
  await expect(card).toContainText("Mit einer Reaktion sammeln");
  await expect(card.getByTestId("workflow-template-trigger")).toContainText("🔖");
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
  // The template names the workflow and its new bot.
  await expect(dialog.getByTestId("workflow-name-input")).toHaveValue("Mit einer Reaktion sammeln");
  await expect(dialog.getByTestId("workflow-bot-name-input")).toHaveValue("Mit einer Reaktion sammeln");
  await dialog.getByTestId("create-workflow-submit").click();

  // The editor marks the channel the template cannot know, and it has the focus.
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  await expect(dialog).toBeHidden();
  const gaps = page.getByTestId("workflow-gaps");
  await expect(gaps.getByTestId("workflow-gap")).toHaveCount(1);
  await expect(gaps.getByTestId("workflow-gap")).toHaveAttribute("data-field", "steps[0].to.conversationId");
  const step = editor.getByTestId("workflow-step");
  await expect(step).toHaveAttribute("data-open", "true");
  await expect(step).toHaveAttribute("data-problem", "true");
  await expect(step.getByTestId("step-channel-error")).toHaveAttribute("data-code", "required");
  await expect(step.getByTestId("step-channel")).toBeFocused();

  // Chosen, the mark and the notice go.
  await step.getByTestId("step-channel").selectOption(collection.id);
  await expect(gaps).toHaveCount(0);
  await expect(step.getByTestId("step-channel-error")).toHaveCount(0);
  await saveAndSwitchOn(page, editor, main);

  // A reaction with 🔖 in the main channel links the message in the collection.
  const [message] = await postMessages(page, main, [`Merken ${randomUUID().slice(0, 8)}`]);
  if (message === undefined) {
    throw new Error("no message");
  }
  await call(
    page,
    "PUT",
    `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${message.id}/reactions/${encodeURIComponent("🔖")}`,
  );
  await openConversation(page, collection.name);
  const collected = page.locator('[data-testid="message"]', { hasText: "hat eine Nachricht gesammelt" });
  await expect(collected.getByTestId("message-author")).toHaveText("Mit einer Reaktion sammeln");
});

test("a workflow is duplicated, exported, and imported into another space after its summary with the hosts it calls", async ({
  page,
}) => {
  const { space } = await spaceOfOne(page);
  const news = await createChannel(page, space, `news-${randomUUID().slice(0, 8)}`);
  const name = `Weiterleitung ${randomUUID().slice(0, 6)}`;
  const created = await call<{ id: string; bot: { id: string } }>(
    page,
    "POST",
    `/api/v1/spaces/${news.spaceId}/workflows`,
    {
      name,
      emoji: "📡",
      trigger: { kind: "manual" },
      bot: { name: "Weiterleiter" },
      mentionChannel: false,
      steps: [
        { id: randomUUID(), type: "send_message", to: { kind: "channel", conversationId: news.id }, text: "Weiter" },
        {
          id: randomUUID(),
          type: "web_request",
          url: "https://hooks.example.com/relay",
          data: [{ key: "text", text: "{{workflow.name}}" }],
        },
      ],
    },
  );
  await openView(page, "workflows");
  await page
    .locator(`[data-testid="workflow-row"][data-name=${JSON.stringify(name)}]`)
    .getByTestId("workflow-link")
    .click();
  const editor = page.getByTestId("workflow-editor");
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  // The secret of the original is shown once only to whoever created it; this test created it through the API.

  // Both take what is saved: while there are unsaved changes, the menu says so and offers neither.
  await editor.getByTestId("workflow-description").fill("Noch nicht gespeichert");
  await editor.getByTestId("workflow-menu").click();
  await expect(page.getByTestId("workflow-duplicate")).toHaveAttribute("data-disabled-reason", "unsaved");
  await expect(page.getByTestId("workflow-export")).toHaveAttribute("data-disabled-reason", "unsaved");
  await page.keyboard.press("Escape");
  await editor.getByTestId("workflow-description").fill("");
  await expect(editor.getByTestId("workflow-form")).not.toHaveAttribute("data-unsaved");

  // "Duplicate" proposes a name that says so and the original's bot, which shows also while the list of bots is not
  // there yet; closing it untouched asks nothing.
  const bots = await holdResponses(page, /^\/api\/v1\/spaces\/[^/]+\/bots$/);
  await editor.getByTestId("workflow-menu").click();
  await page.getByTestId("workflow-duplicate").click();
  const duplicate = page.getByTestId("duplicate-workflow-dialog");
  await expect(duplicate.getByTestId("workflow-name-input")).toHaveValue(`${name} (Kopie)`);
  await expect.poll(() => bots.waiting()).toBe(1);
  await expect(duplicate.getByTestId("workflow-bot")).toHaveValue(created.bot.id);
  await expect(duplicate.locator('[data-testid="workflow-bot"] option:checked')).toHaveText("Weiterleiter");
  await bots.release();
  await page.keyboard.press("Escape");
  await expect(duplicate).toBeHidden();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  // Submitted, the copy opens in the editor, with nothing left to choose.
  await editor.getByTestId("workflow-menu").click();
  await page.getByTestId("workflow-duplicate").click();
  await expect(duplicate.getByTestId("workflow-name-input")).toHaveValue(`${name} (Kopie)`);
  await duplicate.getByTestId("create-workflow-submit").click();
  await expect(duplicate).toBeHidden();
  await expect(page).not.toHaveURL(new RegExp(created.id));
  await expect(editor.getByTestId("workflow-name")).toHaveValue(`${name} (Kopie)`);
  await expect(page.getByTestId("workflow-gaps")).toHaveCount(0);
  // The copy calls out: it has a secret of its own, which is shown once.
  const secret = page.getByTestId("workflow-secret-dialog");
  await expect(secret.getByTestId("created-workflow-secret-value")).not.toHaveValue("");
  await secret.getByTestId("created-workflow-secret-done").click();
  await expect(secret).toBeHidden();

  // "Export" saves the copy as a file.
  const started = page.waitForEvent("download");
  await editor.getByTestId("workflow-menu").click();
  await page.getByTestId("workflow-export").click();
  const download = await started;
  expect(download.suggestedFilename()).toMatch(/^weiterleitung-[0-9a-z]+-kopie\.json$/);
  const path = await download.path();
  const file = JSON.parse(await readFile(path, "utf8")) as { format: string; steps: { id?: string }[] };
  expect(file.format).toBe("nacho.workflow");
  expect(file.steps.every((step) => step.id === undefined)).toBe(true);

  // Imported into another space: before anything is created, the dialog shows what the file does and whom it calls.
  await createSpace(page);
  const dialog = await newWorkflowFrom(page, "file");
  await dialog.getByTestId("workflow-file-input").setInputFiles(path);
  const preview = dialog.getByTestId("workflow-file-preview");
  await expect(preview.getByTestId("workflow-file-step")).toHaveCount(2);
  await expect(preview.getByTestId("workflow-file-step").first()).toContainText(news.name);
  await expect(preview.getByTestId("workflow-file-hosts")).toContainText("hooks.example.com");
  await expect(dialog.getByTestId("workflow-name-input")).toHaveValue(`${name} (Kopie)`);
  await dialog.getByTestId("create-workflow-submit").click();

  // The channel the file named is not in this space: the editor marks it, says what it was, and gives it the focus.
  await expect(dialog).toBeHidden();
  await expect(editor.getByTestId("workflow-form")).toBeVisible();
  const gap = page.getByTestId("workflow-gaps").getByTestId("workflow-gap");
  await expect(gap).toHaveAttribute("data-field", "steps[0].to.conversationId");
  await expect(gap).toContainText(`#${news.name}`);
  // The import has a secret of its own as well; once it is put aside, the place to choose has the focus.
  await expect(secret.getByTestId("created-workflow-secret-value")).not.toHaveValue("");
  await secret.getByTestId("created-workflow-secret-done").click();
  await expect(secret).toBeHidden();
  await expect(editor.getByTestId("workflow-step").first().getByTestId("step-channel")).toBeFocused();
});

test("a file that is no workflow says why at the file field", async ({ page, guard }) => {
  await spaceOfOne(page);
  // The server refuses the file with the step it does not know.
  guard.allowStatus(400, /^\/api\/v1\/spaces\/[0-9a-f-]+\/workflows$/);
  const dialog = await newWorkflowFrom(page, "file");
  const input = dialog.getByTestId("workflow-file-input");
  await input.setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("[1, 2") });
  await expect(dialog.getByTestId("workflow-file-error")).toHaveAttribute("data-problem", "not_json");
  await input.setInputFiles({
    name: "later.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "nacho.workflow", version: 99, name: "Später" })),
  });
  await expect(dialog.getByTestId("workflow-file-error")).toHaveAttribute("data-problem", "later_version");
  // A step this installation does not know: the server refuses the file and the field names the type.
  await input.setInputFiles({
    name: "teleport.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        format: "nacho.workflow",
        version: 1,
        name: "Beam",
        trigger: { kind: "manual" },
        steps: [{ type: "teleport" }],
      }),
    ),
  });
  const preview = dialog.getByTestId("workflow-file-preview");
  await expect(preview.getByTestId("workflow-file-step")).toContainText("teleport");
  await dialog.getByTestId("workflow-bot-name-input").fill("Beamer");
  await dialog.getByTestId("create-workflow-submit").click();
  await expect(dialog.getByTestId("workflow-file-error")).toHaveAttribute("data-problem", "step");
  await expect(dialog.getByTestId("workflow-file-error")).toContainText("teleport");
  // Nothing was created: the dialog stays, and so does the list behind it.
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("workflows-empty")).toBeAttached();
});

test("a file read that finishes after a template was chosen names nothing, and its preview waits for the file", async ({
  page,
}) => {
  await spaceOfOne(page);
  // The browser reads the file only when the test lets it: the template is chosen before the read has finished.
  await page.evaluate(() => {
    const read = Blob.prototype.text;
    const state = window as unknown as { releaseRead?: () => void; readDone?: boolean };
    Blob.prototype.text = function held(this: Blob) {
      return new Promise<string>((resolve) => {
        state.releaseRead = () => {
          void read.call(this).then((content) => {
            resolve(content);
            state.readDone = true;
          });
        };
      });
    };
  });
  const dialog = await newWorkflowFrom(page, "file");
  await dialog.getByTestId("workflow-file-input").setInputFiles({
    name: "late.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "nacho.workflow", version: 1, name: "Aus der Datei", steps: [] })),
  });
  await expect(dialog.getByTestId("workflow-file-reading")).toBeVisible();
  await dialog.locator('[data-testid="workflow-way"][data-way="template"]').click();
  await dialog.locator('[data-testid="workflow-template"][data-key="weekly-check-in"]').click();
  await expect(dialog.getByTestId("workflow-name-input")).toHaveValue("Wöchentliche Runde");
  // The read finishes now, while the template is chosen: the names stay the template's.
  await page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { readDone?: boolean }).readDone === true))
    .toBe(true);
  await expect(dialog.getByTestId("workflow-name-input")).toHaveValue("Wöchentliche Runde");
  await expect(dialog.getByTestId("workflow-bot-name-input")).toHaveValue("Wöchentliche Runde");
  // Back at the file, its preview is there.
  await dialog.locator('[data-testid="workflow-way"][data-way="file"]').click();
  await expect(dialog.getByTestId("workflow-file-name")).toHaveText("Aus der Datei");
  await expect(dialog.getByTestId("workflow-name-input")).toHaveValue("Wöchentliche Runde");
});
