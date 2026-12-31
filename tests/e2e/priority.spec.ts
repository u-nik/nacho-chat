import type { Locator, Page } from "@playwright/test";
import { accessibilityProblems, expectAccessible } from "./support/accessibility.ts";
import { apiError, openView, spacePath } from "./support/app.ts";
import {
  type Conversation,
  call,
  editMessage,
  expectConversation,
  history,
  type Message,
  messageAt,
  openDirect,
  ownMemberId,
  postReply,
  readState,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { holdSend, threadInput } from "./support/interaction.ts";
import { unique } from "./support/unique.ts";

// Important and urgent messages and the request to acknowledge one (docs/specification.md 3.7).

type Level = "standard" | "important" | "urgent";

/** The list of who has acknowledged a message, or who has not. */
const ACKNOWLEDGEMENTS_PATH = /\/messages\/[^/]+\/acknowledgements(\?|$)/;

/** The button "Priority" in the composer of the conversation. */
function priorityButton(page: Page): Locator {
  return page.getByTestId("composer-priority");
}

/** An entry of its menu. */
function levelEntry(page: Page, level: Level): Locator {
  return page.locator(`[data-testid="composer-priority-level"][data-level="${level}"]`);
}

/** What the next message is marked with, above the field. */
function chosenMarks(page: Page): Locator {
  return page.getByTestId("composer-marks");
}

/** The mark with the priority of a message, on it or in the entry of a list. */
function priorityIn(entry: Locator): Locator {
  return entry.getByTestId("priority");
}

/** Chooses a level by mouse; the menu closes and work goes on in the field. */
async function chooseLevel(page: Page, level: Level): Promise<void> {
  await priorityButton(page).click();
  await levelEntry(page, level).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-priority-content")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
}

/** Says something with a priority through the API as the person of the page. */
function postMarked(page: Page, conversation: Conversation, body: string, marks: object): Promise<Message> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages`;
  return call(page, "POST", path, { clientId: crypto.randomUUID(), body, ...marks });
}

/** Lets the Space have messages that delete themselves, as its owner does it in the settings. */
async function allowSelfDeleting(owner: Page, spaceId: string): Promise<void> {
  const { etag } = await call<{ etag: string }>(owner, "GET", `/api/v1/spaces/${spaceId}`);
  await call(owner, "PATCH", `/api/v1/spaces/${spaceId}`, { settings: { selfDeletingMessages: true } }, etag);
}

/** Makes the next message one that deletes itself. */
async function chooseSelfDeleting(page: Page): Promise<void> {
  await page.getByTestId("composer-self-deleting").click();
  await page.locator('[data-testid="self-deleting-time"][data-seconds="600"]').click();
  await expect(page.getByTestId("composer-self-deleting-notice")).toBeVisible();
}

/** Opens the list of who has acknowledged a message. */
async function openAcknowledgements(page: Page, message: Locator): Promise<Locator> {
  await message.getByTestId("acknowledgement-count").click();
  const dialog = page.getByTestId("acknowledgements-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Whom the open tab of the list names. */
function membersIn(dialog: Locator): Locator {
  return dialog.getByTestId("acknowledgement-member");
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`an urgent message asks for an acknowledgement, and its author sees at once who has given it (${colorScheme})`, async ({
    page,
    newSession,
  }) => {
    const { anna, ben, bensPage, main } = await spaceWithTwo(page, newSession);
    await page.emulateMedia({ colorScheme });
    await bensPage.emulateMedia({ colorScheme });

    // Urgent asks for an acknowledgement by itself; the menu stays open and shows it.
    await priorityButton(page).click();
    await expect(levelEntry(page, "standard")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("composer-acknowledgement")).toHaveAttribute("aria-checked", "false");
    await levelEntry(page, "urgent").click();
    await expect(levelEntry(page, "urgent")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("composer-acknowledgement")).toHaveAttribute("aria-checked", "true");
    await expectAccessible(page, '[data-testid="composer-priority-content"]');
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("composer-input")).toBeFocused();
    await expect(priorityIn(chosenMarks(page))).toHaveAttribute("data-priority", "urgent");
    await expect(priorityIn(chosenMarks(page))).toHaveText("Dringend");
    await expect(chosenMarks(page).getByTestId("acknowledgement-requested")).toBeVisible();
    await expect.poll(() => accessibilityProblems(page)).toEqual([]);

    const sent = await sendMessage(page, "Der Server ist weg");
    await expect(priorityIn(sent)).toHaveAttribute("data-priority", "urgent");
    // The next message is a standard one again, and nobody acknowledges what they said themselves.
    await expect(chosenMarks(page)).toHaveCount(0);
    await expect(sent.getByTestId("acknowledge")).toHaveCount(0);
    await expect(sent.getByTestId("acknowledgement-count")).toHaveText("Noch keine Bestätigung");

    // Anna looks at who has not, while Ben acknowledges.
    const dialog = await openAcknowledgements(page, sent);
    await expect(dialog.getByTestId("acknowledgement-members-empty")).toBeVisible();
    await dialog.getByTestId("acknowledgements-tab-missing").click();
    await expect(membersIn(dialog)).toHaveCount(1);
    await expect(membersIn(dialog)).toHaveAttribute("data-name", ben.name);
    await expectAccessible(page, '[data-testid="acknowledgements-dialog"]');

    const received = messageAt(bensPage, 1);
    await expect(priorityIn(received)).toHaveText("Dringend");
    // Whoever hears the history hears it as well.
    await expect(bensPage.getByTestId("message-announcer")).toHaveText(`Dringend: ${anna.name}: Der Server ist weg`);
    const button = received.getByTestId("acknowledge");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(received.getByTestId("acknowledgement-count")).toHaveText("1 Bestätigung");
    await expect.poll(() => accessibilityProblems(bensPage)).toEqual([]);

    // Without reloading, Anna sees the number and Ben's name.
    await expect(membersIn(dialog)).toHaveCount(0);
    await dialog.getByTestId("acknowledgements-tab-given").click();
    await expect(membersIn(dialog)).toHaveAttribute("data-name", ben.name);
    await expect(membersIn(dialog)).toHaveAttribute("data-before-edit", "false");
    await page.keyboard.press("Escape");
    await expect(sent.getByTestId("acknowledgement")).toHaveAttribute("data-count", "1");

    // An edit keeps what was given, and the list says that it was given to another text.
    const [stored] = (
      await call<{ items: Message[] }>(page, "GET", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`)
    ).items;
    await editMessage(page, main, stored as Message, "Der Server ist wieder da");
    await expect(received).toContainText("wieder da");
    await expect(received.getByTestId("acknowledge")).toHaveAttribute("aria-pressed", "true");
    await expect(priorityIn(received)).toHaveText("Dringend");
    await openAcknowledgements(bensPage, received);
    await expect(membersIn(bensPage.getByTestId("acknowledgements-dialog"))).toHaveAttribute(
      "data-before-edit",
      "true",
    );
    await bensPage.keyboard.press("Escape");

    // A click by mistake is taken back.
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(sent.getByTestId("acknowledgement")).toHaveAttribute("data-count", "0");
  });
}

test("priority and acknowledgement go by keyboard, and an acknowledgement stays after some minutes", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  // Ben's device is half a minute behind: the period ends that much later there, and it does end.
  await bensPage.clock.install({ time: Date.now() - 30_000 });
  await bensPage.reload();
  await expect(history(bensPage)).toHaveAttribute("data-ready", "true");

  await priorityButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(levelEntry(page, "standard")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(levelEntry(page, "important")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(levelEntry(page, "important")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("composer-acknowledgement")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(priorityIn(chosenMarks(page))).toHaveText("Wichtig");

  // The button beside the mark takes it away, and work goes on in the field.
  await page.getByTestId("composer-marks-clear").focus();
  await page.keyboard.press("Enter");
  await expect(chosenMarks(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();

  // A request without a priority.
  await priorityButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(levelEntry(page, "standard")).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByTestId("composer-acknowledgement")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("composer-acknowledgement")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  const sent = await sendMessage(page, "Bitte einmal bestätigen");
  await expect(priorityIn(sent)).toHaveCount(0);

  const received = messageAt(bensPage, 1);
  const button = received.getByTestId("acknowledge");
  await button.focus();
  await bensPage.keyboard.press("Space");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button).toBeFocused();
  await bensPage.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await bensPage.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(sent.getByTestId("acknowledgement")).toHaveAttribute("data-count", "1");

  // The button stays where it is, but takes nothing back any more.
  await expect(button).not.toHaveAttribute("aria-disabled", "true");
  await bensPage.clock.fastForward("05:01");
  await expect(button).not.toHaveAttribute("aria-disabled", "true");
  await bensPage.clock.fastForward("00:30");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toBeFocused();
  await bensPage.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(sent.getByTestId("acknowledgement")).toHaveAttribute("data-count", "1");
});

test("the priority stands wherever messages are listed, and acknowledging reads nothing", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const word = unique();
  // Ben is elsewhere: what Anna writes stays unread.
  await openView(bensPage, "members");
  const root = await postMarked(page, main, `Wartung ${word} <@${bensId}>`, {
    priority: "urgent",
    acknowledgementRequested: true,
  });
  const messages = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${root.id}`;
  await call(bensPage, "PUT", `${messages}/acknowledgement`);
  expect(await readState(bensPage, main)).toMatchObject({ lastReadSeq: 0, unreadCount: 1 });

  await call(bensPage, "PUT", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/pins/${root.id}`);
  await call(bensPage, "PUT", `/api/v1/spaces/${main.spaceId}/saved-messages/${root.id}`, {});
  await postReply(bensPage, main, root, "Ist notiert");
  const direct = await openDirect(page, space, [bensId]);
  await postMarked(page, direct, "Schau bitte rein", { priority: "important" });

  await bensPage.goto(`/s/${space.slug}/activity`);
  await expect(priorityIn(bensPage.locator(`[data-testid="activity-entry"][data-message-id="${root.id}"]`))).toHaveText(
    "Dringend",
  );
  await bensPage.goto(`/s/${space.slug}/saved`);
  await expect(priorityIn(bensPage.getByTestId("saved-row"))).toHaveText("Dringend");
  await bensPage.goto(`/s/${space.slug}/threads`);
  await expect(priorityIn(bensPage.getByTestId("thread-link"))).toHaveText("Dringend");
  await bensPage.goto(`${spacePath(space.slug, "search")}?q=${word}`);
  await expect(priorityIn(bensPage.getByTestId("search-hit"))).toHaveText("Dringend");

  await bensPage.goto(`/s/${space.slug}/c/${direct.id}?directs=all`);
  const entry = bensPage.locator(`[data-testid="directs-entry"][data-conversation-id="${direct.id}"]`);
  await expect(priorityIn(entry)).toHaveText("Wichtig");
  await expect(entry.getByTestId("directs-text")).toHaveText("Schau bitte rein");

  await bensPage.goto(`/s/${space.slug}/c/${main.id}?thread=${root.id}`);
  await expectConversation(bensPage, main.name);
  await expect(priorityIn(bensPage.getByTestId("thread-root"))).toHaveText("Dringend");
  await expect(bensPage.getByTestId("thread-root").getByTestId("acknowledge")).toHaveAttribute("aria-pressed", "true");
  // A reply takes neither.
  await expect(threadInput(bensPage)).toBeVisible();
  await expect(bensPage.getByTestId("thread").getByTestId("composer-priority")).toHaveCount(0);
  await bensPage.goto(`/s/${space.slug}/c/${main.id}?pins=true`);
  await expect(priorityIn(bensPage.getByTestId("pin-link"))).toHaveText("Dringend");
});

test("a message for later keeps its priority and its request, a draft neither", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const input = page.getByTestId("composer-input");
  await chooseLevel(page, "urgent");
  await input.fill("Morgen früh ist Wartung");
  const menu = await holdSend(page, page.getByTestId("composer"));
  await menu.locator('[data-testid="send-later-option"][data-kind="tomorrow"]').click();
  await expect(page.getByTestId("toast-scheduled")).toBeVisible();
  await expect(chosenMarks(page)).toHaveCount(0);

  // What was begun and left is there again, but not what it was marked with.
  await chooseLevel(page, "important");
  await input.fill("Noch nicht fertig");
  await page.goto(`/s/${space.slug}/drafts?tab=scheduled`);
  const row = page.getByTestId("scheduled-row");
  await expect(priorityIn(row)).toHaveText("Dringend");
  await expect(row.getByTestId("acknowledgement-requested")).toBeVisible();
  await row.getByTestId("scheduled-send-now").click();
  await expect(priorityIn(messageAt(bensPage, 1))).toHaveText("Dringend", { timeout: 30_000 });
  await expect(messageAt(bensPage, 1).getByTestId("acknowledge")).toBeVisible();

  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expect(input).toContainText("Noch nicht fertig");
  await expect(chosenMarks(page)).toHaveCount(0);
});

test("in a narrow window the buttons of the composer stay in one row, and nothing scrolls sideways", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  for (const each of [page, bensPage]) {
    await each.setViewportSize({ width: 320, height: 700 });
  }
  const input = page.getByTestId("composer-input");
  // At rest only the paper clip and Send stand beside the field.
  await expect(priorityButton(page)).toHaveCount(0);
  await input.click();
  await expect(priorityButton(page)).toBeVisible();
  // The flag and the timer stand at the end of the text; for one more button, the row below it has no room.
  await expect(page.getByTestId("composer-self-deleting")).toBeVisible();
  const [priority, timer, field, attach, send] = await Promise.all(
    ["composer-priority", "composer-self-deleting", "composer-input", "composer-attach", "composer-send"].map((testId) =>
      page.getByTestId(testId).boundingBox(),
    ),
  );
  for (const button of [priority, timer]) {
    expect(button?.y).toBeLessThan(send?.y ?? 0);
    expect(button?.x).toBeGreaterThanOrEqual((field?.x ?? 0) + (field?.width ?? 0));
  }
  expect(priority?.y).toBe(timer?.y);
  expect(field?.width).toBeGreaterThan(160);
  expect(attach?.y).toBe(send?.y);
  await chooseLevel(page, "urgent");
  await expect(priorityIn(chosenMarks(page))).toBeVisible();
  const sent = await sendMessage(page, "Bitte alle Fenster schließen, gleich kommt ein Unwetter");
  await expect(priorityIn(sent)).toBeVisible();

  const received = messageAt(bensPage, 1);
  await received.getByTestId("acknowledge").click();
  await expect(received.getByTestId("acknowledge")).toHaveAttribute("aria-pressed", "true");
  const dialog = await openAcknowledgements(page, sent);
  await expect(membersIn(dialog)).toHaveCount(1);
  await expectAccessible(page, '[data-testid="acknowledgements-dialog"]');
  for (const each of [page, bensPage]) {
    expect(await each.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test("in the chat with oneself a message has a priority, and there is nobody to ask", async ({ page, newSession }) => {
  const { space } = await spaceWithTwo(page, newSession);
  const own = await openDirect(page, space, [await ownMemberId(page, space)]);
  await page.goto(`/s/${space.slug}/c/${own.id}`);
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await priorityButton(page).click();
  await levelEntry(page, "urgent").click();
  await expect(page.getByTestId("composer-acknowledgement")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(chosenMarks(page).getByTestId("acknowledgement-requested")).toHaveCount(0);
  const sent = await sendMessage(page, "Steuer abgeben");
  await expect(priorityIn(sent)).toHaveText("Dringend");
  await expect(sent.getByTestId("acknowledgement")).toHaveCount(0);
});

test("a message that deletes itself has a priority and asks nobody: opening it says as much", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);

  // The request that comes with "Urgent" goes as soon as the message deletes itself, and the menu says why.
  await chooseLevel(page, "urgent");
  await expect(chosenMarks(page).getByTestId("acknowledgement-requested")).toBeVisible();
  await chooseSelfDeleting(page);
  await expect(priorityIn(chosenMarks(page))).toHaveText("Dringend");
  await expect(chosenMarks(page).getByTestId("acknowledgement-requested")).toHaveCount(0);
  await priorityButton(page).click();
  const request = page.getByTestId("composer-acknowledgement");
  await expect(request).toHaveAttribute("aria-checked", "false");
  await expect(request).toHaveAttribute("aria-disabled", "true");
  await expect(request).toContainText("Mit einer selbstlöschenden Nachricht nicht möglich");
  await expectAccessible(page, '[data-testid="composer-priority-content"]');
  await page.keyboard.press("Escape");
  await expect.poll(() => accessibilityProblems(page)).toEqual([]);

  // Back to an ordinary message, the request counts again, also after another level in between.
  await chooseLevel(page, "important");
  await chooseLevel(page, "urgent");
  await page.getByTestId("composer-self-deleting-off").click();
  await expect(chosenMarks(page).getByTestId("acknowledgement-requested")).toBeVisible();
  await chooseSelfDeleting(page);
  await expect(chosenMarks(page).getByTestId("acknowledgement-requested")).toHaveCount(0);

  await page.getByTestId("composer-input").fill("Der Code ist 4711");
  await page.getByTestId("composer-input").press("Enter");
  const sent = messageAt(page, 1);
  await expect(sent.getByTestId("self-deleting")).toHaveAttribute("data-standing", "author");
  await expect(priorityIn(sent)).toHaveAttribute("data-priority", "urgent");
  await expect(chosenMarks(page)).toHaveCount(0);

  // Covered, it is urgent for whoever reads it, and there is nothing to acknowledge, also once it is open.
  const received = messageAt(bensPage, 1);
  await expect(priorityIn(received)).toHaveText("Dringend");
  await received.getByTestId("self-deleting-open").click();
  await expect(received.getByTestId("message-body")).toHaveText("Der Code ist 4711");
  await expect(received.getByTestId("acknowledge")).toHaveCount(0);
  await expect(sent.getByTestId("acknowledgement-count")).toHaveCount(0);
});

test("once the message is gone, by hand or by retention, the list of who acknowledged it closes", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, main } = await spaceWithTwo(page, newSession);
  const byHand = await postMarked(page, main, "Bitte lesen", { acknowledgementRequested: true });
  const byRetention = await postMarked(page, main, "Bitte auch lesen", { acknowledgementRequested: true });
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
          seq: byRetention.seq,
          saidUntil: new Date().toISOString(),
          pinCount: 0,
        }),
      );
  });
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  const messagePath = (message: Message) =>
    `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${message.id}`;

  // Deleted in another window: the button that opened the list is gone, and the focus stays in the conversation.
  const dialog = await openAcknowledgements(page, messageAt(page, byHand.seq));
  await expect(dialog.getByTestId("acknowledgement-members-empty")).toBeVisible();
  await call(page, "DELETE", messagePath(byHand));
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("history-scroller")).toBeFocused();

  await openAcknowledgements(page, messageAt(page, byRetention.seq));
  await expect(dialog.getByTestId("acknowledgement-members-empty")).toBeVisible();
  guard.allowStatus(404, ACKNOWLEDGEMENTS_PATH);
  await page.route(ACKNOWLEDGEMENTS_PATH, (route) => route.fulfill(apiError(404, "not_found")));
  expire();
  // What may show such a message reloads up to five seconds after the event.
  await expect(dialog).toHaveCount(0, { timeout: 10_000 });
});
