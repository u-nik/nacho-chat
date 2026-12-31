import type { Locator, Page } from "@playwright/test";
import { apiError, confirmAlert, openView } from "./support/app.ts";
import {
  bodyAt,
  call,
  type Conversation,
  createChannel,
  editMessage,
  expectConversation,
  joinChannel,
  type Message,
  messageAt,
  openConversation,
  openMessageMenu,
  postMessages,
  sendMessage,
  spaceWithTwo,
  storedMessages,
  untilFound,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { attach, card, expectImageLoaded, pending, pngFile, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { openThread, replyInThread, thread } from "./support/interaction.ts";

const MESSAGES_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages$/;

function dialog(page: Page): Locator {
  return page.getByTestId("forward-dialog");
}

/** A destination in the dialog, found by its kind and the name it is listed under there. */
function target(page: Page, kind: "conversation" | "member", name: string): Locator {
  return dialog(page).locator(`[data-testid="forward-target"][data-kind="${kind}"][data-name=${JSON.stringify(name)}]`);
}

/** Opens the dialog that forwards this message through its menu. */
async function openForward(page: Page, message: Locator): Promise<void> {
  await openMessageMenu(page, message);
  await page.getByTestId("message-forward").click();
  await expect(dialog(page).getByTestId("forward-search")).toBeFocused();
}

/** The copy that the message at this position carries. */
function forwardedAt(page: Page, seq: number): Locator {
  return messageAt(page, seq).getByTestId("forwarded");
}

async function deleteMessage(page: Page, conversation: Conversation, message: Message): Promise<void> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${message.id}`;
  await call(page, "DELETE", path);
}

test("a message with files reaches another channel with its author and time, as a copy that ends with the original", {
  tag: "@stores",
}, async ({ page, newSession }) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const plans = await createChannel(page, space, "planung");
  await joinChannel(bensPage, space, plans);
  const notes = textFile("Notizen.txt", "Besprechung am Montag\n");
  const photo = pngFile("Skizze.png", 640, 400);
  await attach(bensPage, [notes, photo]);
  await expect(pending(bensPage, notes.name)).toHaveAttribute("data-status", "ready");
  await expect(pending(bensPage, photo.name)).toHaveAttribute("data-status", "ready");
  const original = await sendMessage(bensPage, "Hier der Grundriss");
  await expect(card(original, notes.name)).toHaveAttribute("data-status", "released");
  await expectImageLoaded(original.getByTestId("attachment-image"));

  await openConversation(bensPage, plans.name);
  await openForward(page, messageAt(page, 1));
  await dialog(page).getByTestId("forward-search").fill("plan");
  await target(page, "conversation", plans.name).click();
  // The dialog shows what goes out. The original is in a public channel: nobody reads more than before.
  const preview = dialog(page).getByTestId("forward-preview");
  await expect(preview.getByTestId("forwarded-author")).toHaveText(ben.name);
  await expect(preview.getByTestId("message-body")).toHaveText("Hier der Grundriss");
  await expect(preview.getByTestId("forwarded-file")).toHaveText([notes.name, photo.name]);
  await expect(dialog(page).getByTestId("forward-warning")).toHaveCount(0);
  await dialog(page).getByTestId("forward-comment").fill("Bitte bis Montag ansehen");
  await dialog(page).getByTestId("forward-send").click();
  await expect(dialog(page)).toHaveCount(0);

  // It arrives with the comment on top and the original below, files included.
  await expect(bodyAt(bensPage, 1).first()).toHaveText("Bitte bis Montag ansehen");
  const received = forwardedAt(bensPage, 1);
  await expect(received.getByTestId("forwarded-author")).toHaveText(ben.name);
  const [stored] = await storedMessages(page, main);
  const written = await call<{ createdAt: string }>(
    page,
    "GET",
    `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${stored?.id}`,
  );
  await expect(received.getByTestId("forwarded-time")).toHaveAttribute("datetime", written.createdAt);
  await expect(received.getByTestId("message-body")).toHaveText("Hier der Grundriss");
  await expect(card(received, notes.name)).toHaveAttribute("data-status", "released");
  await expectImageLoaded(received.getByTestId("attachment-image"));
  const href = await card(received, notes.name).getByTestId("attachment-download").getAttribute("href");
  expect(await (await bensPage.request.get(href ?? "")).text()).toBe("Besprechung am Montag\n");

  // The notice leads to the message; from there the way goes back to the original.
  await page.getByTestId("toast-forwarded").getByRole("button").click();
  await expectConversation(page, plans.name);
  await expect(messageAt(page, 1)).toHaveAttribute("data-anchor", "true");
  await expect(forwardedAt(page, 1).getByTestId("forwarded-origin")).toHaveText(`aus #${main.name}`);
  await forwardedAt(page, 1).getByTestId("forwarded-origin").click();
  await expectConversation(page, main.name);
  await expect(messageAt(page, 1)).toHaveAttribute("data-anchor", "true");
  await openConversation(page, plans.name);

  // The search finds the text of the copy where it was forwarded to.
  await untilFound(page, main.spaceId, "grundriss", 2);
  await openView(page, "search");
  await page.getByTestId("search-input").fill("grundriss");
  await page.getByTestId("search-input").press("Enter");
  const hit = page.locator(`[data-testid="search-hit"][data-conversation-id="${plans.id}"]`);
  await expect(hit.getByTestId("forwarded").getByTestId("search-match")).toHaveText("Grundriss");
  await hit.getByTestId("search-hit-link").click();
  await expectConversation(page, plans.name);

  // An edit of the original does not reach the copy; its deletion takes text and files away, live.
  await editMessage(bensPage, main, stored as Message, "Hier der neue Grundriss");
  await deleteMessage(bensPage, main, stored as Message);
  for (const reader of [page, bensPage]) {
    const copy = forwardedAt(reader, 1);
    await expect(copy.getByTestId("forwarded-deleted")).toHaveText("Das Original wurde gelöscht");
    await expect(copy.getByTestId("forwarded-author")).toHaveText(ben.name);
    await expect(copy.getByTestId("message-body")).toHaveCount(0);
    await expect(copy.getByTestId("message-attachments")).toHaveCount(0);
    await expect(copy.getByTestId("forwarded-origin")).toHaveCount(0);
    await expect(bodyAt(reader, 1)).toHaveText("Bitte bis Montag ansehen");
  }
});

test("a message from a private channel goes to a person after a warning, and they do not learn where it comes from", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const secret = await createChannel(page, space, "vorstand", { private: true });
  await postMessages(page, secret, ["Der Umzug ist im März"]);
  await openConversation(page, secret.name);

  await openForward(page, messageAt(page, 1));
  // There is no conversation with Ben yet: the server finds him among the members.
  await dialog(page).getByTestId("forward-search").fill(ben.name);
  await target(page, "member", ben.name).click();
  await expect(dialog(page).getByTestId("forward-warning")).toContainText(ben.name);
  await expect(dialog(page).getByTestId("forward-warning")).toContainText("jetzt und später");
  // Back to the choice and to the same person, now with a conversation of their own; the comment stays.
  await dialog(page).getByTestId("forward-comment").fill("Nur für dich");
  await dialog(page).getByTestId("forward-change").click();
  await expect(dialog(page).getByTestId("forward-search")).toBeFocused();
  await dialog(page).getByTestId("forward-search").fill(ben.name);
  await target(page, "conversation", ben.name).click();
  await expectField(dialog(page).getByTestId("forward-comment")).toHaveValue("Nur für dich");
  await dialog(page).getByTestId("forward-comment").fill("");
  await dialog(page).getByTestId("forward-send").click();
  await expect(page.getByTestId("toast-forwarded")).toContainText(ben.name);

  // Ben reads who wrote it, and only that it comes from a private conversation: the server says no more either.
  await openConversation(bensPage, anna.name);
  const received = forwardedAt(bensPage, 1);
  await expect(received.getByTestId("message-body")).toHaveText("Der Umzug ist im März");
  await expect(received.getByTestId("forwarded-author")).toHaveText(anna.name);
  await expect(received.getByTestId("forwarded-place")).toHaveText("aus einer privaten Unterhaltung");
  await expect(received.getByTestId("forwarded-origin")).toHaveCount(0);
  const list = await bensPage.request.get(
    `/api/v1/spaces/${secret.spaceId}/conversations/${new URL(bensPage.url()).pathname.split("/").at(-1)}/messages`,
  );
  const answer = await list.text();
  expect(answer).toContain("Der Umzug ist im März");
  expect(answer).not.toContain(secret.id);
  expect(answer).not.toContain(secret.name);

  // Saved for later, it says there what it forwards: it has no text of its own.
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-save").click();
  await expect(messageAt(bensPage, 1).getByTestId("message-saved")).toBeVisible();
  await bensPage.getByTestId("nav-saved").click();
  const kept = bensPage.getByTestId("saved-row").getByTestId("forwarded");
  await expect(kept.getByTestId("forwarded-author")).toHaveText(anna.name);
  await expect(kept.getByTestId("message-body")).toHaveText("Der Umzug ist im März");
  // The activity has one line for it, and says there what it forwards as well.
  await bensPage.getByTestId("nav-activity").click();
  await expect(bensPage.getByTestId("activity-entry").getByTestId("activity-text")).toHaveText("Der Umzug ist im März");
  await openConversation(bensPage, anna.name);

  // Anna reads both, and gets back.
  await openConversation(page, ben.name);
  await forwardedAt(page, 1).getByTestId("forwarded-origin").click();
  await expectConversation(page, secret.name);

  // Passed on without a comment, it is still Anna's message, and still a private one.
  const channel = await createChannel(bensPage, space, "umzug");
  await openForward(bensPage, messageAt(bensPage, 1));
  await dialog(bensPage).getByTestId("forward-search").fill(channel.name);
  await target(bensPage, "conversation", channel.name).click();
  await expect(dialog(bensPage).getByTestId("forward-preview").getByTestId("forwarded-author")).toHaveText(anna.name);
  await expect(dialog(bensPage).getByTestId("forward-warning")).toContainText(`#${channel.name}`);
  await dialog(bensPage).getByTestId("forward-send").click();
  await openConversation(bensPage, channel.name);
  await expect(forwardedAt(bensPage, 1).getByTestId("forwarded-author")).toHaveText(anna.name);
  await expect(forwardedAt(bensPage, 1).getByTestId("forwarded-place")).toHaveText("aus einer privaten Unterhaltung");
});

test("forwarding works with the keyboard alone, and a failure keeps the comment", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space, main } = await spaceWithTwo(page, newSession);
  await createChannel(page, space, "ablage");
  await postMessages(page, main, ["Bitte weitersagen"]);

  await messageAt(page, 1).getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("message-forward").focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByTestId("forward-search")).toBeFocused();
  await page.keyboard.type("abl");
  await expect(target(page, "conversation", "ablage")).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("Enter");
  const comment = dialog(page).getByTestId("forward-comment");
  await expect(comment).toBeFocused();

  // Escape closes the suggestion list first; with something written, the dialog asks before it goes.
  await page.keyboard.type(`Für @${ben.name.slice(0, 3)}`);
  await expect(page.getByTestId("suggestions")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  await expect(comment).toBeFocused();

  // The space is full: the reason stands in the dialog, and nothing is lost.
  guard.allowStatus(429, MESSAGES_PATH);
  await page.route(
    (url) => MESSAGES_PATH.test(url.pathname),
    (route) => (route.request().method() === "POST" ? route.fulfill(apiError(429, "limit_reached")) : route.fallback()),
  );
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByTestId("forward-error")).toContainText("Speicher");
  await expectField(comment).toHaveValue(`Für @${ben.name.slice(0, 3)}`);
  await page.unrouteAll({ behavior: "wait" });

  await comment.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(messageAt(page, 1).getByTestId("message-menu")).toBeFocused();
  await openConversation(page, "ablage");
  await expect(bodyAt(page, 1).first()).toHaveText(`Für @${ben.name.slice(0, 3)}`);
  await expect(forwardedAt(page, 1).getByTestId("message-body")).toHaveText("Bitte weitersagen");
});

test("closing the dialog with a comment asks first, and what cannot be forwarded does not offer it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [root] = await postMessages(bensPage, main, ["Wer kommt?"]);
  await createChannel(page, space, "ablage");

  // A reply is forwarded from its thread.
  await openThread(page, messageAt(page, 1));
  const reply = await replyInThread(page, "Ich komme");
  await openForward(page, reply);
  await dialog(page).getByTestId("forward-search").fill("ablage");
  await target(page, "conversation", "ablage").click();
  await dialog(page).getByTestId("forward-comment").fill("Eine Zusage");
  await page.keyboard.press("Escape");
  await confirmAlert(page);
  await expect(dialog(page)).toHaveCount(0);

  await openForward(page, thread(page).getByTestId("thread-root").getByTestId("message").first());
  await dialog(page).getByTestId("forward-search").fill("ablage");
  await target(page, "conversation", "ablage").click();
  // Its author deletes it while the dialog is open.
  await deleteMessage(bensPage, main, root as Message);
  await expect(dialog(page).getByTestId("forward-gone")).toBeVisible();
  await expect(dialog(page).getByTestId("forward-send")).toBeDisabled();
  await dialog(page).getByTestId("forward-cancel").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(messageAt(page, 1).first().getByTestId("message-menu")).toHaveCount(0);
});

test("the comment mentions people of the destination, and an edit changes only the comment", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, "ablage");
  await joinChannel(bensPage, space, channel);
  await postMessages(page, main, ["Der Termin steht"]);
  await openForward(page, messageAt(page, 1));
  await dialog(page).getByTestId("forward-search").fill("ablage");
  await target(page, "conversation", "ablage").click();
  const comment = dialog(page).getByTestId("forward-comment");
  await comment.pressSequentially(`Siehe @${ben.name.slice(0, 3)}`);
  await page.getByTestId("suggestions").getByText(ben.name).first().click();
  await expectField(comment).toHaveValue(`Siehe @${ben.name} `);
  await dialog(page).getByTestId("forward-send").click();
  await expect(dialog(page)).toHaveCount(0);

  await openConversation(page, channel.name);
  await expect(messageAt(page, 1).getByTestId("mention").first()).toContainText(ben.name);
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  // The copy stays in sight, and the comment may go.
  await expect(forwardedAt(page, 1)).toBeVisible();
  await page.getByTestId("message-editor-input").fill("");
  await page.getByTestId("message-editor-save").click();
  await expect(messageAt(page, 1)).toHaveAttribute("data-edited", "true");
  await expect(bodyAt(page, 1)).toHaveText("Der Termin steht");
  await openConversation(bensPage, channel.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Der Termin steht");
});
