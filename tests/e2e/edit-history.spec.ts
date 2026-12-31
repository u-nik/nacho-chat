import type { Locator, Page, Route } from "@playwright/test";
import { accessibilityProblems, expectAccessible } from "./support/accessibility.ts";
import { apiError, expectLayerEntry, expectLayersClosed } from "./support/app.ts";
import {
  archiveChannel,
  bodyAt,
  type Conversation,
  call,
  createChannel,
  editMessage,
  expectConversation,
  type Message,
  messageAt,
  numbered,
  openConversation,
  openMessageMenu,
  postMessages,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, replyAt, replyInThread } from "./support/interaction.ts";

const VERSIONS_PATH = /\/messages\/[^/]+\/versions$/;
const MESSAGE_PATH = /\/messages\/[^/]+$/;

function dialog(page: Page): Locator {
  return page.getByTestId("versions-dialog");
}

/** The texts in the open dialog, the newest first. */
function texts(page: Page): Locator {
  return dialog(page).getByTestId("version").getByTestId("message-body");
}

/** The text with this number in the open dialog: the first one the message had is 1. */
function version(page: Page, number: number): Locator {
  return dialog(page).locator(`[data-testid="version"][data-number="${number}"]`);
}

function versionsPath(conversation: Conversation, message: Message): string {
  return `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages/${message.id}/versions`;
}

/** A message of the person of the page that said each of these texts, the last one now. */
async function editedMessage(page: Page, conversation: Conversation, said: string[]): Promise<Message> {
  const [first = "", ...edits] = said;
  const [message] = await postMessages(page, conversation, [first]);
  if (message === undefined) {
    throw new Error("the message was not sent");
  }
  for (const text of edits) {
    await editMessage(page, conversation, message, text);
  }
  return message;
}

test("the author opens what the message said and brings a text back with two clicks, and nobody else can", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const message = await editedMessage(page, main, ["Treffen um **zehn**", "Treffen um elf", "Treffen um zwölf"]);
  const mine = messageAt(page, 1);
  await expect(bodyAt(page, 1)).toHaveText("Treffen um zwölf");

  await mine.getByTestId("message-edited").click();
  await expect(texts(page)).toHaveText(["Treffen um zwölf", "Treffen um elf", "Treffen um zehn"]);
  // As in the history, with its Markdown.
  await expect(version(page, 1).locator("strong")).toHaveText("zehn");
  await expect(dialog(page).getByTestId("version-time")).toHaveCount(3);
  await expect(version(page, 3)).toHaveAttribute("data-current", "true");
  await expect(version(page, 3).getByTestId("version-current")).toBeVisible();
  await expect(version(page, 3).getByTestId("version-restore")).toHaveCount(0);
  await expect(dialog(page).getByTestId("version-current")).toHaveCount(1);
  await expect(dialog(page).getByTestId("versions-incomplete")).toHaveCount(0);

  await version(page, 1).getByTestId("version-restore").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(bodyAt(page, 1)).toHaveText("Treffen um zehn");
  await expect(mine.getByTestId("message-edited")).toBeFocused();

  // Ben reads the text that is back, and that the message was edited: as text, with nothing to open.
  const theirs = messageAt(bensPage, 1);
  await expect(bodyAt(bensPage, 1)).toHaveText("Treffen um zehn");
  await expect(theirs.getByTestId("message-edited")).toBeVisible();
  await expect(theirs.getByRole("button", { name: "(bearbeitet)" })).toHaveCount(0);
  await openMessageMenu(bensPage, theirs);
  await expect(bensPage.getByTestId("message-show-versions")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  expect((await bensPage.request.get(versionsPath(main, message))).status()).toBe(404);

  // Bringing a text back is an edit: what it replaced is kept, and the first text is there twice. What the message says
  // now is not offered again.
  await mine.getByTestId("message-edited").click();
  await expect(texts(page)).toHaveText(["Treffen um zehn", "Treffen um zwölf", "Treffen um elf", "Treffen um zehn"]);
  await expect(version(page, 1).getByTestId("version-restore")).toHaveCount(0);
  await expect(version(page, 2).getByTestId("version-restore")).toBeVisible();
});

test("with the keyboard, the menu opens the history and the focus comes back to the message", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const plain = await sendMessage(page, "Nie bearbeitet");
  await editedMessage(page, main, ["Entwurf", "Fertig"]);
  const mine = messageAt(page, 2);
  await expect(bodyAt(page, 2)).toHaveText("Fertig");

  await openMessageMenu(page, plain);
  await expect(page.getByTestId("message-edit")).toBeVisible();
  await expect(page.getByTestId("message-show-versions")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-menu-content")).toHaveCount(0);

  await mine.getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-menu-content")).toBeVisible();
  await page.getByTestId("message-show-versions").focus();
  await page.keyboard.press("Enter");
  await expect(texts(page)).toHaveText(["Fertig", "Entwurf"]);
  await expectLayerEntry(page);
  // Escape closes it and changes nothing.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expectLayersClosed(page);
  await expect(mine.getByTestId("message-menu")).toBeFocused();
  await expect(bodyAt(page, 2)).toHaveText("Fertig");

  await mine.getByTestId("message-edited").focus();
  await page.keyboard.press("Enter");
  const restore = version(page, 1).getByTestId("version-restore");
  await expect(restore).toBeVisible();
  // The one text that can be brought back is a step from the button that closes the dialog.
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(restore).toBeFocused({ timeout: 250 });
  }).toPass();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(bodyAt(page, 2)).toHaveText("Entwurf");
  await expect(mine.getByTestId("message-edited")).toBeFocused();
});

test("a reply in a thread has its history there", async ({ page, newSession }) => {
  await spaceWithTwo(page, newSession);
  await sendMessage(page, "Frage");
  await openThread(page, inHistory(page, 1));
  const reply = await replyInThread(page, "Antwort");
  await openMessageMenu(page, reply);
  await page.getByTestId("message-edit").click();
  await page.getByTestId("message-editor-input").fill("Bessere Antwort");
  await page.keyboard.press("Enter");
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Bessere Antwort");

  await reply.getByTestId("message-edited").click();
  await version(page, 1).getByTestId("version-restore").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(replyAt(page, 1).getByTestId("message-body")).toHaveText("Antwort");
  await expect(reply.getByTestId("message-edited")).toBeFocused();
});

test("in an archived channel the history can be read and nothing brought back", async ({ page, newSession }) => {
  const { space } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, "ablage");
  await editedMessage(page, channel, ["Vorher", "Nachher"]);
  await archiveChannel(page, channel);
  await openConversation(page, channel.name);
  await openMessageMenu(page, messageAt(page, 1));
  await expect(page.getByTestId("message-edit")).toHaveCount(0);
  await page.getByTestId("message-show-versions").click();
  await expect(texts(page)).toHaveText(["Nachher", "Vorher"]);
  await expect(dialog(page).getByTestId("version-restore")).toHaveCount(0);
});

test("the open history follows the message, says what went wrong and what it does not have", async ({
  page,
  newSession,
  guard,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const message = await editedMessage(page, main, ["Eins", "Zwei"]);
  const mine = messageAt(page, 1);

  // The list does not load: the dialog says so, and loads it on request.
  guard.allowStatus(400, VERSIONS_PATH);
  await page.route(VERSIONS_PATH, (route) => route.fulfill(apiError(400, "invalid_request")));
  await mine.getByTestId("message-edited").click();
  await expect(dialog(page).getByTestId("error-panel")).toBeVisible();
  await page.unroute(VERSIONS_PATH);
  await dialog(page).getByTestId("error-panel").getByRole("button").click();
  await expect(texts(page)).toHaveText(["Zwei", "Eins"]);

  // An edit from another window is there at once.
  await editMessage(page, main, message, "Drei");
  await expect(texts(page)).toHaveText(["Drei", "Zwei", "Eins"]);

  // A text the server refuses stays where it is, with the reason.
  guard.allowStatus(403, MESSAGE_PATH);
  await page.route(MESSAGE_PATH, (route) =>
    route.request().method() === "PATCH" ? route.fulfill(apiError(403, "forbidden")) : route.fallback(),
  );
  await version(page, 1).getByTestId("version-restore").click();
  await expect(dialog(page).getByTestId("version-restore-error")).toHaveAttribute("data-code", "forbidden");
  await expect(version(page, 1).getByTestId("version-restore")).toBeEnabled();
  await page.unroute(MESSAGE_PATH);

  // The message is deleted in another window: its history goes with it, and the focus stays in the conversation.
  await call(page, "DELETE", versionsPath(main, message).replace(/\/versions$/, ""));
  await expect(dialog(page)).toHaveCount(0);
  await expect(mine).toHaveAttribute("data-deleted", "true");
  await expect(mine.getByTestId("message-edited")).toHaveCount(0);
  await expect(page.getByTestId("history-scroller")).toBeFocused();

  // A message edited before texts were kept: the dialog says that some are missing.
  const old = await editedMessage(page, main, ["Alt", "Neu"]);
  await page.route(VERSIONS_PATH, async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as { items: unknown[] };
    await route.fulfill({ response, json: { ...list, items: list.items.slice(0, 1), originalKept: false } });
  });
  await expect(bodyAt(page, old.seq)).toHaveText("Neu");
  await messageAt(page, old.seq).getByTestId("message-edited").click();
  await expect(texts(page)).toHaveText(["Neu"]);
  await expect(dialog(page).getByTestId("versions-incomplete")).toBeVisible();
});

test("a text on its way back outlives the dialog: a refusal is said, and the next dialog stays open", async ({
  page,
  newSession,
  guard,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  await editedMessage(page, main, ["Eins", "Zwei", "Eins", "Drei"]);
  await editedMessage(page, main, ["Vorher", "Nachher"]);
  await expect(bodyAt(page, 2)).toHaveText("Nachher");
  // The test answers the next edit when it wants to.
  const heldEdit = async (): Promise<Route> => {
    let route: Route | null = null;
    await page.route(MESSAGE_PATH, (next) => {
      if (route === null && next.request().method() === "PATCH") {
        route = next;
        return;
      }
      return next.fallback();
    });
    await version(page, 1).getByTestId("version-restore").click();
    await expect.poll(() => route !== null).toBe(true);
    return route as unknown as Route;
  };

  // Only the text that was chosen says so, not the other one that reads the same.
  await messageAt(page, 1).getByTestId("message-edited").click();
  const refused = await heldEdit();
  await expect(version(page, 1).getByTestId("version-restore")).toHaveAttribute("aria-busy", "true");
  await expect(version(page, 3).getByTestId("version-restore")).toHaveAttribute("aria-busy", "false");
  await expect(version(page, 3).getByTestId("version-restore")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  guard.allowStatus(403, MESSAGE_PATH);
  await refused.fulfill(apiError(403, "forbidden"));
  await expect(page.getByTestId("toast-error-forbidden")).toContainText("Die Nachricht wurde nicht geändert");
  await expect(bodyAt(page, 1)).toHaveText("Drei");
  await page.unroute(MESSAGE_PATH);

  await messageAt(page, 1).getByTestId("message-edited").click();
  const late = await heldEdit();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await messageAt(page, 2).getByTestId("message-edited").click();
  await expect(texts(page)).toHaveText(["Nachher", "Vorher"]);
  await late.continue();
  await expect(bodyAt(page, 1)).toHaveText("Eins");
  await expect(texts(page)).toHaveText(["Nachher", "Vorher"]);
});

test("a refusal stands at the text it is about, however long the history is", async ({ page, newSession, guard }) => {
  const { main } = await spaceWithTwo(page, newSession);
  await editedMessage(page, main, numbered(25, "Fassung"));
  await messageAt(page, 1).getByTestId("message-edited").click();
  await expect(texts(page)).toHaveCount(25);
  guard.allowStatus(403, MESSAGE_PATH);
  await page.route(MESSAGE_PATH, (route) =>
    route.request().method() === "PATCH" ? route.fulfill(apiError(403, "forbidden")) : route.fallback(),
  );
  await version(page, 1).getByTestId("version-restore").click();
  await expect(version(page, 1).getByTestId("version-restore-error")).toBeInViewport({ ratio: 1 });
});

test("once the message is gone, its history closes for good and the conversation stays where it is", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const message = await editedMessage(page, main, ["Alt", "Neu"]);
  await postMessages(page, main, numbered(120));
  // The end is not loaded: on the way there, the message leaves what is loaded.
  await page.goto(message.permalink);
  await expectConversation(page, main.name);
  await messageAt(page, 1).getByTestId("message-edited").click();
  await expect(texts(page)).toHaveText(["Neu", "Alt"]);
  const scroller = page.getByTestId("history-scroller");
  const before = await scroller.evaluate((element) => element.scrollTop);
  await call(page, "DELETE", versionsPath(main, message).replace(/\/versions$/, ""));
  await expect(dialog(page)).toHaveCount(0);
  await expect(scroller).toBeFocused();
  // The placeholder is a line lower than the text was at most.
  expect(Math.abs((await scroller.evaluate((element) => element.scrollTop)) - before)).toBeLessThan(48);
  await page.getByTestId("history-jump-latest").click();
  await expect(messageAt(page, 121)).toBeInViewport();
  await expect(messageAt(page, 1)).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
});

test("what retention deleted is not shown in an open history either", async ({ page, newSession, guard }) => {
  const { space, main } = await spaceWithTwo(page, newSession);
  const message = await editedMessage(page, main, ["Alt", "Neu"]);
  // The server deletes by the clock, days after a message was sent: the test says the event, and that nothing is left.
  let expire = () => {};
  await page.routeWebSocket(/\/ws$/, (socket) => {
    socket.connectToServer().onMessage((data) => socket.send(data));
    expire = () =>
      socket.send(
        JSON.stringify({
          type: "messages.expired",
          spaceId: main.spaceId,
          conversationId: main.id,
          seq: message.seq,
          saidUntil: new Date().toISOString(),
          pinCount: 0,
        }),
      );
  });
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  await messageAt(page, 1).getByTestId("message-edited").click();
  await expect(texts(page)).toHaveText(["Neu", "Alt"]);
  guard.allowStatus(404, VERSIONS_PATH);
  await page.route(VERSIONS_PATH, (route) => route.fulfill(apiError(404, "not_found")));
  expire();
  // The client asks again up to five seconds after the event (EXPIRY_RELOAD_PACE_MS).
  await expect(dialog(page)).toHaveCount(0, { timeout: 15_000 });
});

test("the history is accessible in both color schemes and fits a narrow window", async ({ page, newSession }) => {
  const { main } = await spaceWithTwo(page, newSession);
  const long = "Donaudampfschifffahrtsgesellschaft".repeat(8);
  await editedMessage(page, main, [`Erste Fassung ${long}`, "Zweite Fassung", "Dritte Fassung"]);
  const mine = messageAt(page, 1);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await accessibilityProblems(page)).toEqual([]);
    await mine.getByTestId("message-edited").click();
    await expect(texts(page)).toHaveCount(3);
    await expectAccessible(page, '[data-testid="versions-dialog"]');
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expectLayersClosed(page);
  }

  await page.setViewportSize({ width: 390, height: 740 });
  await openMessageMenu(page, mine);
  await page.getByTestId("message-show-versions").click();
  await expect(texts(page)).toHaveCount(3);
  // The dialog takes the whole window, and nothing in it reaches past its edge.
  await expect.poll(async () => (await dialog(page).boundingBox())?.width).toBe(390);
  const overflow = await dialog(page).evaluate((element) =>
    Array.from(element.querySelectorAll("*")).some((inner) => inner.getBoundingClientRect().right > 390),
  );
  expect(overflow).toBe(false);
  await version(page, 1).getByTestId("version-restore").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(bodyAt(page, 1)).toContainText("Erste Fassung");
  // The sheet the dialog was opened from is gone; its button has the focus.
  await expect(mine.getByTestId("message-menu")).toBeFocused();
});
