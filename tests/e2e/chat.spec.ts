import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import {
  apiError,
  confirmAlert,
  controlEvents,
  conversationUrl,
  createSpace,
  expectInSpace,
  expectShell,
  holdReads,
  holdResponses,
  loseEvents,
  muteEvents,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import {
  addToChannel,
  archiveChannel,
  bodies,
  bodyAt,
  type Conversation,
  conversationLink,
  createChannel,
  deleteChannel,
  editMessage,
  expectConversation,
  history,
  joinChannel,
  mainChannel,
  messageAt,
  numbered,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  railUnread,
  readState,
  rowOf,
  sendMessage,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";
import { unique } from "./support/unique.ts";

// Die eigenen Konversationen eines Space.
const CONVERSATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
// Die Nachrichten einer Konversation, eine einzelne Nachricht, eine einzelne Konversation und der Lesestand in ihr.
const MESSAGE_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages$/;
const MESSAGE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+$/;
const CONVERSATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+$/;
const READ_STATE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/read-state$/;

/** Sendet über die API und wartet, bis die Seiten die letzte der Nachrichten zeigen. */
async function postAndShow(author: Page, conversation: Conversation, texts: string[], ...views: Page[]): Promise<void> {
  const posted = await postMessages(author, conversation, texts);
  const last = posted.at(-1);
  if (last === undefined) {
    return;
  }
  for (const view of views) {
    await expect(bodyAt(view, last.seq)).toHaveText(last.body);
  }
}

/**
 * Nimmt dem Fenster den Fokus oder gibt ihn zurück. Playwright hält jedes Fenster für das vordere; der Test stellt
 * deshalb die Auskunft um, die die Seite abfragt, und meldet ihr den Wechsel.
 */
async function setFocused(page: Page, focused: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => value });
    window.dispatchEvent(new Event(value ? "focus" : "blur"));
  }, focused);
}

/** Die Plätze der Nachrichten, die gerade im Dokument stehen, in ihrer Reihenfolge dort. */
async function shownSeqs(page: Page): Promise<number[]> {
  return page.getByTestId("message").evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute("data-seq"))));
}

test("eine Nachricht steht bei der anderen Person sofort im Verlauf, in der Reihenfolge des Servers", async ({
  page,
  newSession,
}) => {
  const { anna, ben, bensPage } = await spaceWithTwo(page, newSession);
  // Noch hat niemand geschrieben.
  await expect(page.getByTestId("history-empty")).toBeVisible();
  await expect(bensPage.getByTestId("history-empty")).toBeVisible();

  const first = await sendMessage(page, "Hallo Ben");
  await expect(first.getByTestId("message-author")).toHaveText(anna.name);
  await expect(page.getByTestId("history-start")).toBeVisible();
  await expect(page.getByTestId("history-empty")).toHaveCount(0);

  // Bei Ben steht sie ohne Neuladen, unter Annas Namen, und wird angesagt.
  await expect(bodyAt(bensPage, 1)).toHaveText("Hallo Ben");
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-own", "false");
  await expect(messageAt(bensPage, 1).getByTestId("message-author")).toHaveText(anna.name);
  await expect(bensPage.getByTestId("message-announcer")).toHaveText(`${anna.name}: Hallo Ben`);

  await sendMessage(bensPage, "Hallo Anna");
  await expect(bodyAt(page, 2)).toHaveText("Hallo Anna");
  await expect(messageAt(page, 2).getByTestId("message-author")).toHaveText(ben.name);
  await sendMessage(page, "Schön, dass du da bist");
  await sendMessage(page, "Wie geht es dir?");

  for (const view of [page, bensPage]) {
    await expect(bodies(view)).toHaveText(["Hallo Ben", "Hallo Anna", "Schön, dass du da bist", "Wie geht es dir?"]);
    // Antwort und Event treffen beide ein und ergeben doch eine Nachricht: Keine steht doppelt.
    await expect(view.getByTestId("message")).toHaveCount(4);
    await expect(view.getByTestId("outgoing-message")).toHaveCount(0);
    await expect(view.getByTestId("day-divider")).toHaveCount(1);
    // Was dieselbe Person kurz nacheinander schreibt, steht unter einem Namen.
    await expect(messageAt(view, 3)).toHaveAttribute("data-grouped", "false");
    await expect(messageAt(view, 4)).toHaveAttribute("data-grouped", "true");
  }
  // Angesagt wird nur, was andere schreiben: Bei Anna ist es Bens Nachricht geblieben.
  await expect(page.getByTestId("message-announcer")).toHaveText(`${ben.name}: Hallo Anna`);
});

test("Ungelesenes zählt in Seitenleiste und Space-Leiste live mit und fällt mit dem Lesen", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const rail = railItem(bensPage, space.slug);

  // Ben ist im Space, aber nicht in der Konversation.
  await openView(bensPage, "members");
  await expect(link).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "eins");
  await expect(link).toHaveAttribute("data-unread", "1");
  await sendMessage(page, "zwei");
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(link.getByTestId("unread-count")).toHaveText("2");
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(railUnread(rail)).toHaveText("2");
  // Anna schreibt selbst: Bei ihr ist nichts ungelesen.
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
  await expect(railItem(page, space.slug)).toHaveAttribute("data-unread", "0");

  // Wer die Konversation öffnet und ihr Ende sieht, hat gelesen.
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 2)).toHaveText("zwei");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(link.getByTestId("unread-count")).toHaveCount(0);
  await expect(rail).toHaveAttribute("data-unread", "0");
  await expect(railUnread(rail)).toHaveCount(0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 0 });

  // In einem anderen Space, nach dem Neuladen: Vom ersten kennt die Seite nur noch seinen Zähler.
  const other = await createSpace(bensPage);
  await bensPage.reload();
  await expectInSpace(bensPage, other);
  await expectShell(bensPage, ben);
  await expect(rail).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "drei");
  await expect(rail).toHaveAttribute("data-unread", "1");
  await sendMessage(page, "vier");
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(railUnread(rail)).toHaveText("2");
  await expect(railItem(bensPage, other.slug)).toHaveAttribute("data-unread", "0");

  // Der Klick auf den Space führt in die Konversation zurück; das Lesen dort leert auch den Zähler an der Leiste.
  await rail.click();
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 4)).toHaveText("vier");
  await expect(rail).toHaveAttribute("data-unread", "0");
  await expect(link).toHaveAttribute("data-unread", "0");
});

test("Ungelesenes aus einem Channel, in den jemand eben erst aufgenommen wurde, zählt auch am Space, den die Seite gerade nicht zeigt", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const rail = railItem(bensPage, space.slug);

  // Ben wechselt in einen anderen Space, ohne neu zu laden: Vom ersten kennt die Seite noch die Liste von vorhin.
  const elsewhere = await createSpace(bensPage);
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Anna nimmt ihn in einen Channel auf, den diese Liste nicht führt, und schreibt dort.
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  await addToChannel(page, closed, bensId);
  await postMessages(page, closed, ["eins"]);
  await expect(rail).toHaveAttribute("data-unread", "1");
  await postMessages(page, closed, ["zwei"]);
  await expect(rail).toHaveAttribute("data-unread", "2");
  await expect(railUnread(rail)).toHaveText("2");
  await expect(railItem(bensPage, elsewhere.slug)).toHaveAttribute("data-unread", "0");

  // Ben wechselt zurück. Die Liste des Space ist schon beantwortet, als die nächste Nachricht eintrifft: Die Antwort kennt sie nicht.
  const held = await holdResponses(bensPage, CONVERSATION_LIST_PATH);
  await rail.click();
  await expect.poll(() => held.waiting()).toBeGreaterThan(0);
  await postMessages(page, closed, ["drei"]);
  await expect(rail).toHaveAttribute("data-unread", "3");
  await held.release();

  // Zurück im Space steht der Channel mit seinem Zähler in der Seitenleiste, auch mit dem, was unterwegs dazukam.
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveAttribute("data-unread", "3");
  await expect(rail).toHaveAttribute("data-unread", "3");
});

test("wird jemand in einen Channel aufgenommen, während die Seite zum ersten Mal in dessen Space wechselt, steht der Channel danach in der Seitenleiste", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const rail = railItem(bensPage, space.slug);
  // Ben lädt die Seite in einem anderen Space: Vom ersten kennt sie keine Liste.
  const elsewhere = await createSpace(bensPage);
  await bensPage.reload();
  await expectInSpace(bensPage, elsewhere);
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });

  // Er wechselt hinüber. Die Liste ist zum ersten Mal unterwegs und schon beantwortet, und noch zeigt sie niemand, als Anna ihn aufnimmt und dort schreibt.
  const held = await holdResponses(bensPage, CONVERSATION_LIST_PATH);
  await rail.click();
  await expect.poll(() => held.waiting()).toBeGreaterThan(0);
  await addToChannel(page, closed, bensId);
  await postMessages(page, closed, ["eins"]);
  // Die Nachricht kommt nach dem Event zur Aufnahme an: Zählt die Leiste sie, hat die Seite auch jenes verarbeitet.
  await expect(rail).toHaveAttribute("data-unread", "1");
  await held.release();

  // Die Antwort von vorher kennt den Channel nicht; die Seite lädt die Liste neu, sobald sie zu sehen ist.
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-unread", "1");
});

test("der Zähler eines Space, den die Seite nicht zeigt, fällt mit der eigenen Antwort von anderswo und mit einem gelöschten Channel", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const rail = railItem(bensPage, space.slug);
  const first = await createChannel(page, space, `eins-${unique()}`);
  const second = await createChannel(page, space, `zwei-${unique()}`);
  await joinChannel(bensPage, space, first);
  await joinChannel(bensPage, space, second);
  await expect(conversationLink(bensPage, second.name)).toBeVisible();
  // Ben zeigt einen anderen Space; im ersten sammelt sich Ungelesenes in zwei Channels.
  await createSpace(bensPage);
  await postMessages(page, first, ["a", "b"]);
  await postMessages(page, second, ["c"]);
  await expect(rail).toHaveAttribute("data-unread", "3");

  // Er antwortet von einem anderen Gerät: Damit ist der Channel gelesen, und kein Event nennt den Lesestand.
  await postMessages(bensPage, first, ["Antwort von unterwegs"]);
  await expect(rail).toHaveAttribute("data-unread", "1");

  // Der andere Channel wird gelöscht: Sein Ungelesenes zählt nicht mehr. Annas Seite führt ihn in ihrer Liste, fragt nach ihm und erfährt so, dass es ihn nicht mehr gibt.
  guard.allowStatus(404, CONVERSATION_PATH);
  await deleteChannel(page, second);
  await expect(rail).toHaveAttribute("data-unread", "0");
});

test("ein Fenster im Hintergrund meldet nichts als gelesen", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);

  // Ben hat die Konversation offen, aber ein anderes Fenster vor sich: Was ankommt, bleibt ungelesen.
  await setFocused(bensPage, false);
  await sendMessage(page, "eins");
  await expect(bodyAt(bensPage, 1)).toHaveText("eins");
  await expect(link).toHaveAttribute("data-unread", "1");
  await sendMessage(page, "zwei");
  await expect(bodyAt(bensPage, 2)).toHaveText("zwei");
  await expect(link).toHaveAttribute("data-unread", "2");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 0, unreadCount: 2 });

  // Zurück im Fenster, ist gelesen, was zu sehen ist.
  await setFocused(bensPage, true);
  await expect(link).toHaveAttribute("data-unread", "0");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 0 });
});

test("wer sendet, während sein Lesestand noch unterwegs ist, sendet erst danach", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);

  // Bens Meldung, gelesen zu haben, bleibt auf dem Weg zum Server hängen, bis der Test sie lässt.
  const order: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await bensPage.route(
    (url) => READ_STATE_PATH.test(url.pathname),
    async (route) => {
      order.push("gemeldet");
      await held;
      const response = await route.fetch();
      order.push("beantwortet");
      await route.fulfill({ response });
    },
  );
  bensPage.on("request", (request) => {
    if (request.method() === "POST" && MESSAGE_LIST_PATH.test(new URL(request.url()).pathname)) {
      order.push("gesendet");
    }
  });
  await sendMessage(page, "eins");
  await expect(bodyAt(bensPage, 1)).toHaveText("eins");
  await expect.poll(() => order).toEqual(["gemeldet"]);

  // Ben antwortet sofort. Käme seine Nachricht vor der Meldung an, setzte die Meldung den Lesestand hinter sie zurück.
  const input = bensPage.getByTestId("composer-input");
  await input.fill("zwei");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(bensPage.getByTestId("outgoing-message")).toHaveCount(1);
  expect(order).toEqual(["gemeldet"]);

  release();
  await expect(messageAt(bensPage, 2)).toHaveAttribute("data-own", "true");
  await expect(bensPage.getByTestId("outgoing-message")).toHaveCount(0);
  expect(order).toEqual(["gemeldet", "beantwortet", "gesendet"]);
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 2, unreadCount: 0 });
});

test("der Trenner „Neu“ steht vor der ersten ungelesenen Nachricht und bleibt, solange die Konversation offen ist", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const divider = bensPage.getByTestId("unread-divider");

  // Die erste Nachricht liest Ben mit: Sie ist nie neu.
  await sendMessage(page, "schon gelesen");
  await expect(bodyAt(bensPage, 1)).toHaveText("schon gelesen");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(divider).toHaveCount(0);

  // Ben ist woanders, während Anna weiterschreibt.
  await openView(bensPage, "members");
  await sendMessage(page, "neu eins");
  await sendMessage(page, "neu zwei");
  await expect(link).toHaveAttribute("data-unread", "2");

  await openConversation(bensPage, main.name);
  await expect(divider).toHaveCount(1);
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");
  // Gelesen ist nun alles. Der Trenner bleibt, damit die Stelle zu finden ist, auch wenn Neues dazukommt.
  await expect(link).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "neu drei");
  await expect(bodyAt(bensPage, 4)).toHaveText("neu drei");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(divider).toHaveCount(1);
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");

  // Beim nächsten Öffnen ist nichts mehr neu.
  await openView(bensPage, "members");
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 4)).toHaveText("neu drei");
  await expect(divider).toHaveCount(0);
});

test("„Als ungelesen markieren“ setzt den Lesestand zurück und lässt ihn stehen, bis die Konversation neu geöffnet wird", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  const divider = bensPage.getByTestId("unread-divider");
  await postAndShow(page, main, ["eins", "zwei", "drei"], page, bensPage);
  await expect(link).toHaveAttribute("data-unread", "0");

  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-unread", "2");
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 1, unreadCount: 2 });

  // Der Stand bleibt stehen, obwohl Ben das Ende sieht und Neues dazukommt.
  await sendMessage(page, "vier");
  await expect(bodyAt(bensPage, 4)).toHaveText("vier");
  await expect(link).toHaveAttribute("data-unread", "3");
  await sendMessage(page, "fünf");
  await expect(bodyAt(bensPage, 5)).toHaveText("fünf");
  await expect(link).toHaveAttribute("data-unread", "4");
  await expect(divider).toHaveCount(1);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 1, unreadCount: 4 });

  // Neu geöffnet, liest Ben wieder: Der Trenner zeigt die Stelle, der Stand folgt dem Ende.
  await openView(bensPage, "members");
  await openConversation(bensPage, main.name);
  await expect(rowOf(bensPage, divider).getByTestId("message")).toHaveAttribute("data-seq", "2");
  await expect(link).toHaveAttribute("data-unread", "0");
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 5, unreadCount: 0 });
});

test("wer nach dem Markieren im Verlauf weiterrollt, liest wieder", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const link = conversationLink(bensPage, main.name);
  await postAndShow(page, main, numbered(40), bensPage);
  await expect(link).toHaveAttribute("data-unread", "0");

  await openMessageMenu(bensPage, messageAt(bensPage, 38));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "3");

  // Ben rollt ein Stück nach oben: Das Ende ist nicht mehr zu sehen, die Schaltfläche führt dorthin zurück.
  await bensPage.getByTestId("history-scroller").hover();
  await bensPage.mouse.wheel(0, -600);
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "false");
  await expect(bensPage.getByTestId("new-messages")).toBeVisible();
  await expect(link).toHaveAttribute("data-unread", "3");

  // Wieder am Ende, gilt als gelesen, was dort steht.
  await bensPage.mouse.wheel(0, 5_000);
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "true");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(bensPage.getByTestId("new-messages")).toHaveCount(0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 40, unreadCount: 0 });
});

test("Bearbeiten und Löschen stehen sofort auch bei der anderen Person", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const message = await sendMessage(page, "Erste Fassung");
  const untouched = await sendMessage(page, "Bleibt, wie sie ist");
  await expect(bodyAt(bensPage, 2)).toHaveText("Bleibt, wie sie ist");
  const editor = page.getByTestId("message-editor-input");

  // Mit der Tastatur: das Menü der Nachricht, dann „Bearbeiten“. Der Fokus steht im Feld, das den Text schon trägt.
  await message.getByTestId("message-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-copy-link")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-mark-unread")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-reply-in-thread")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("message-edit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Erste Fassung");

  // Escape verwirft, was getippt wurde, und gibt den Fokus an das Menü der Nachricht zurück.
  await editor.fill("Verworfen");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 1)).toHaveText("Erste Fassung");
  await expect(message).toHaveAttribute("data-edited", "false");
  await expect(message.getByTestId("message-menu")).toBeFocused();

  // Enter speichert; die Nachricht trägt danach ihren Hinweis, bei beiden.
  await openMessageMenu(page, message);
  await page.getByTestId("message-edit").click();
  await editor.fill("Zweite Fassung");
  await editor.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 1)).toHaveText("Zweite Fassung");
  await expect(message).toHaveAttribute("data-edited", "true");
  await expect(message.getByTestId("message-edited")).toBeVisible();
  await expect(bodyAt(bensPage, 1)).toHaveText("Zweite Fassung");
  await expect(messageAt(bensPage, 1).getByTestId("message-edited")).toBeVisible();

  // Derselbe Text ist keine Bearbeitung.
  await openMessageMenu(page, untouched);
  await page.getByTestId("message-edit").click();
  await expect(editor).toHaveValue("Bleibt, wie sie ist");
  await editor.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(untouched).toHaveAttribute("data-edited", "false");
  await expect(untouched.getByTestId("message-edited")).toHaveCount(0);

  // Löschen fragt nach. An der Stelle der Nachricht bleibt ein Platzhalter, bei beiden; der Fokus bleibt im Verlauf.
  await openMessageMenu(page, message);
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  for (const view of [page, bensPage]) {
    await expect(messageAt(view, 1)).toHaveAttribute("data-deleted", "true");
    await expect(messageAt(view, 1).getByTestId("message-deleted")).toBeVisible();
    await expect(messageAt(view, 1).getByTestId("message-body")).toHaveCount(0);
    await expect(messageAt(view, 1).getByTestId("message-menu")).toHaveCount(0);
    await expect(bodies(view)).toHaveText(["Bleibt, wie sie ist"]);
    await expect(view.getByTestId("message")).toHaveCount(2);
  }
  await expect(page.getByTestId("history-scroller")).toBeFocused();
});

test("Bearbeiten mit der Maus: Ein Fehler steht am Feld, und die Antwort schließt nur das Feld ihrer Nachricht", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  await postMessages(page, main, numbered(48));
  await expect(bodyAt(page, 48)).toHaveText("Nachricht 48");
  const last = messageAt(page, 48);
  const editor = last.getByTestId("message-editor");
  const input = last.getByTestId("message-editor-input");

  // Der erste Versuch scheitert am Server, der zweite bleibt unterwegs, bis der Test ihn lässt.
  guard.allowStatus(500, MESSAGE_PATH);
  let saves = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => MESSAGE_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.fallback();
        return;
      }
      saves += 1;
      if (saves === 1) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      if (saves === 2) {
        await held;
      }
      await route.fallback();
    },
  );

  // Der Fehler steht am Feld, mit dem Text, der nicht ankam. „Abbrechen“ verwirft ihn.
  await openMessageMenu(page, last);
  await page.getByTestId("message-edit").click();
  await input.fill("Kommt nicht an");
  await last.getByTestId("message-editor-save").click();
  await expect(last.getByTestId("message-editor-error")).toBeVisible();
  await expect(editor).toHaveAttribute("data-saving", "false");
  await expect(input).toHaveValue("Kommt nicht an");
  await last.getByTestId("message-editor-cancel").click();
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 48)).toHaveText("Nachricht 48");
  await expect(last).toHaveAttribute("data-edited", "false");

  // Solange gespeichert wird, bleibt das Feld stehen: weder Escape noch „Abbrechen“ nehmen die Änderung zurück.
  await openMessageMenu(page, last);
  await page.getByTestId("message-edit").click();
  await input.fill("Zweite Fassung");
  await last.getByTestId("message-editor-save").click();
  await expect(editor).toHaveAttribute("data-saving", "true");
  await expect(last.getByTestId("message-editor-save")).toBeDisabled();
  await expect(last.getByTestId("message-editor-cancel")).toBeDisabled();
  await input.press("Escape");
  await expect(editor).toHaveAttribute("data-saving", "true");
  await expect(input).toHaveValue("Zweite Fassung");

  // Inzwischen beginnt die Person eine andere Nachricht zu bearbeiten. Die Antwort auf die erste ändert die erste und lässt das zweite Feld offen.
  const other = messageAt(page, 47);
  const otherInput = other.getByTestId("message-editor-input");
  await openMessageMenu(page, other);
  await page.getByTestId("message-edit").click();
  await otherInput.fill("Entwurf an der anderen");
  release();
  await expect(bodyAt(page, 48)).toHaveText("Zweite Fassung");
  await expect(last).toHaveAttribute("data-edited", "true");
  await expect(page.getByTestId("message-editor")).toHaveCount(1);
  await expect(otherInput).toHaveValue("Entwurf an der anderen");

  // Der Entwurf gehört dem Verlauf, nicht der Zeile: Rollt sie aus dem Dokument und wieder hinein, steht er noch da.
  await page.getByTestId("history-scroller").hover();
  await page.mouse.wheel(0, -100_000);
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(other).toHaveCount(0);
  await page.mouse.wheel(0, 100_000);
  await expect(other).toBeInViewport();
  await expect(otherInput).toHaveValue("Entwurf an der anderen");
  await otherInput.press("Enter");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(bodyAt(page, 47)).toHaveText("Entwurf an der anderen");
  expect(saves).toBe(3);
});

test("ein Owner löscht die Nachricht eines Mitglieds; bearbeiten kann sie nur, wer sie schrieb", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Von Anna");
  await expect(bodyAt(bensPage, 1)).toHaveText("Von Anna");
  await sendMessage(bensPage, "Von Ben");
  await expect(bodyAt(page, 2)).toHaveText("Von Ben");

  // Ben ist Mitglied: An Annas Nachricht bietet sein Menü weder das Bearbeiten noch das Löschen.
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await expect(bensPage.getByTestId("message-copy-link")).toBeVisible();
  await expect(bensPage.getByTestId("message-mark-unread")).toBeVisible();
  await expect(bensPage.getByTestId("message-edit")).toHaveCount(0);
  await expect(bensPage.getByTestId("message-delete")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("message-menu-content")).toHaveCount(0);
  // An seiner eigenen beides.
  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await expect(bensPage.getByTestId("message-edit")).toBeVisible();
  await expect(bensPage.getByTestId("message-delete")).toBeVisible();
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("message-menu-content")).toHaveCount(0);

  // Anna ist Owner: Bens Nachricht kann sie löschen, aber nicht bearbeiten. Die Rückfrage nennt, wessen Nachricht es ist.
  await openMessageMenu(page, messageAt(page, 2));
  await expect(page.getByTestId("message-delete")).toBeVisible();
  await expect(page.getByTestId("message-edit")).toHaveCount(0);
  await page.getByTestId("message-delete").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(ben.name);
  await confirmAlert(page);
  for (const view of [page, bensPage]) {
    await expect(messageAt(view, 2)).toHaveAttribute("data-deleted", "true");
    await expect(messageAt(view, 2).getByTestId("message-deleted")).toBeVisible();
    await expect(bodies(view)).toHaveText(["Von Anna"]);
  }
});

test("ein Entwurf gehört zu seiner Konversation und übersteht Wechsel und Neuladen", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  // Ein zweiter Channel, über die API angelegt: Er steht ohne Neuladen in der Seitenleiste.
  const other = await createChannel(page, space, `entwurf-${unique()}`);
  await expect(conversationLink(page, other.name)).toHaveAttribute("data-kind", "public");
  const input = page.getByTestId("composer-input");

  await input.fill("Halb fertig");
  await openConversation(page, other.name);
  await expect(input).toHaveValue("");
  await input.fill("Etwas anderes");
  await openConversation(page, main.name);
  await expect(input).toHaveValue("Halb fertig");

  await page.reload();
  await expectConversation(page, main.name);
  await expect(input).toHaveValue("Halb fertig");
  await openConversation(page, other.name);
  await expect(input).toHaveValue("Etwas anderes");

  // Gesendet ist der Entwurf weg; der andere bleibt.
  await input.press("Enter");
  await expect(bodyAt(page, 1)).toHaveText("Etwas anderes");
  await expect(input).toHaveValue("");

  // Auch das Bearbeiten gehört zur Konversation: Wer wechselt und zurückkommt, findet kein offenes Feld vor.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-edit").click();
  await page.getByTestId("message-editor-input").fill("Nicht gespeichert");
  await openConversation(page, main.name);
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(input).toHaveValue("Halb fertig");
  await openConversation(page, other.name);
  await expect(bodyAt(page, 1)).toHaveText("Etwas anderes");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);

  await page.reload();
  await expectConversation(page, other.name);
  await expect(input).toHaveValue("");
  await openConversation(page, main.name);
  await expect(input).toHaveValue("Halb fertig");
});

test("Markdown wird dargestellt, HTML bleibt Text", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);

  await sendMessage(
    page,
    "**fett** und *kursiv* und ~~gestrichen~~ und `code`\n[ein Link](https://example.com/pfad?a=1)",
  );
  await sendMessage(page, "- eins\n- zwei\n\n> ein Zitat\n\n```\nconst x = 1;\n```");
  await sendMessage(
    page,
    [
      '<b>kein HTML</b> <img src="x"> <script>window.kaputt = 1</script>',
      "# keine Überschrift",
      "![kein Bild](https://example.com/bild.png)",
      "[kein Link](javascript:window.kaputt=1)",
    ].join("\n"),
  );

  // Die andere Person sieht dasselbe wie die, die schrieb.
  for (const view of [page, bensPage]) {
    const inline = bodyAt(view, 1);
    await expect(inline.getByRole("strong")).toHaveText("fett");
    await expect(inline.getByRole("emphasis")).toHaveText("kursiv");
    await expect(inline.getByRole("deletion")).toHaveText("gestrichen");
    await expect(inline.getByRole("code")).toHaveText("code");
    // Ein Link öffnet in einem neuen Tab und verrät dem Ziel nichts über die Herkunft.
    const link = inline.getByRole("link", { name: /ein Link/ });
    await expect(link).toHaveAttribute("href", "https://example.com/pfad?a=1");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");

    const blocks = bodyAt(view, 2);
    await expect(blocks.getByRole("list")).toHaveCount(1);
    await expect(blocks.getByRole("listitem")).toHaveText(["eins", "zwei"]);
    await expect(blocks.getByRole("blockquote")).toHaveText("ein Zitat");
    await expect(blocks.getByRole("code")).toHaveText(/const x = 1;/);

    // Was nicht zur Teilmenge gehört, bleibt der Text, der getippt wurde.
    const raw = bodyAt(view, 3);
    await expect(raw).toContainText('<b>kein HTML</b> <img src="x"> <script>window.kaputt = 1</script>');
    await expect(raw).toContainText("# keine Überschrift");
    await expect(raw).toContainText("kein Link");
    await expect(raw.getByRole("heading")).toHaveCount(0);
    await expect(raw.getByRole("img")).toHaveCount(0);
    await expect(raw.getByRole("link", { name: /kein Link/ })).toHaveCount(0);
    expect(await view.evaluate(() => "kaputt" in window)).toBe(false);
  }
});

test("eine Nachricht, die tiefer verschachtelt, als sich darstellen lässt, steht als Text im Verlauf", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);

  // Über die API, wie es jemand mit Absicht täte, und so lang, wie eine Nachricht sein darf: Tausende Listenzeichen in einer Zeile, Tausende Sterne um ein Wort. An beidem scheiterte die Darstellung, und mit ihr der ganze Verlauf.
  const lists = `${"- ".repeat(4900)}tief\n**fett** und \`code\` für <@${annasId}>`;
  const stars = `${"*".repeat(4000)}betont${"*".repeat(4000)}`;
  await postMessages(bensPage, main, [lists, stars, "**danach**"]);

  for (const view of [page, bensPage]) {
    // Der Verlauf steht, und was danach kam, ist dargestellt wie immer.
    await expect(bodyAt(view, 3)).toHaveText("danach");
    await expect(bodyAt(view, 3)).toHaveAttribute("data-markdown", "true");
    await expect(bodyAt(view, 3).getByRole("strong")).toHaveText("danach");
    // Die beiden stehen da, wie sie getippt wurden: mit ihren Zeichen, ohne Liste und ohne Betonung.
    for (const seq of [1, 2]) {
      await expect(bodyAt(view, seq)).toHaveAttribute("data-markdown", "false");
      await expect(bodyAt(view, seq).getByRole("list")).toHaveCount(0);
      await expect(bodyAt(view, seq).getByRole("strong")).toHaveCount(0);
      await expect(bodyAt(view, seq).getByRole("code")).toHaveCount(0);
    }
    await expect(bodyAt(view, 1)).toContainText("- - - tief\n**fett** und `code` für ");
    await expect(bodyAt(view, 2)).toHaveText(stars);
    // Eine Mention darin bleibt eine Mention.
    await expect(bodyAt(view, 1).getByTestId("mention")).toHaveText(`@${anna.name}`);
  }
});

test("einen langen Text liest ein Worker mit Zeitgrenze: Was zu lange braucht, steht als Text da, Gewöhnliches dargestellt", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Nirgends zu tief, aber der Parser braucht dafür ein Vielfaches der Zeitgrenze: Auf der Seite gelesen, stünde der Verlauf jedes Mal still.
  const slow = "*a_".repeat(3300);
  // Lang, aber gewöhnlich: weit über dem, was die Seite sofort selbst liest.
  const long = `**Anfang**\n\n${"Ein ganz gewöhnlicher Satz mit `code` darin. ".repeat(40)}\n\n- eins\n- zwei`;
  await postMessages(bensPage, main, [slow, long, "**danach**"]);

  for (const view of [page, bensPage]) {
    await expect(bodyAt(view, 3).getByRole("strong")).toHaveText("danach");
    await expect(bodyAt(view, 1)).toHaveAttribute("data-markdown", "false");
    await expect(bodyAt(view, 1)).toHaveText(slow);
    await expect(bodyAt(view, 1).getByRole("emphasis")).toHaveCount(0);
    await expect(bodyAt(view, 2)).toHaveAttribute("data-markdown", "true");
    await expect(bodyAt(view, 2).getByRole("strong")).toHaveText("Anfang");
    await expect(bodyAt(view, 2).getByRole("listitem")).toHaveText(["eins", "zwei"]);
  }
});

test("Enter sendet, Umschalt+Enter beginnt eine neue Zeile", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  const send = page.getByTestId("composer-send");

  // Ohne Text geht nichts hinaus, auch nicht mit Leerraum allein.
  await expect(send).toBeDisabled();
  await input.fill("   ");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await expect(page.getByTestId("history-empty")).toBeVisible();

  await input.fill("Zeile eins");
  await input.press("Shift+Enter");
  await input.pressSequentially("Zeile zwei");
  await expect(input).toHaveValue("Zeile eins\nZeile zwei");
  await input.press("Enter");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(input).toHaveValue("");
  // Eine Nachricht mit zwei Zeilen, nicht zwei Nachrichten.
  await expect(page.getByTestId("message")).toHaveCount(1);
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual(["Zeile eins\nZeile zwei"]);
  expect(await bodyAt(page, 1).innerText()).toBe("Zeile eins\nZeile zwei");

  // Die Schaltfläche sendet wie Enter; der Fokus bleibt im Feld.
  await input.fill("Mit der Maus");
  await send.click();
  await expect(bodyAt(page, 2)).toHaveText("Mit der Maus");
  await expect(input).toHaveValue("");

  // Kommt die Grenze in Sicht, zählt das Feld die freien Zeichen: am Text, wie der Server ihn speichert, also ohne den Leerraum am Ende.
  const counter = page.getByTestId("composer-counter");
  await expect(counter).toHaveCount(0);
  await input.fill(`${"a".repeat(9_000)}  \n`);
  await expect(counter).toHaveAttribute("data-remaining", "1000");
  await expect(send).toBeEnabled();
  // Was zu viel ist, zählt es auch, und gesendet wird nichts.
  await input.fill("a".repeat(10_001));
  await expect(counter).toHaveAttribute("data-remaining", "-1");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await expect(input).toHaveValue("a".repeat(10_001));
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);
  await expect(page.getByTestId("message")).toHaveCount(2);
  await input.fill("a".repeat(8_999));
  await expect(counter).toHaveCount(0);
});

test("ein Space öffnet in der zuletzt geöffneten Konversation", async ({ page }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  const main = await mainChannel(page, first);
  // Neu angelegt, öffnet er im Haupt-Channel.
  await expectConversation(page, main.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, main.id));
  await expect(conversationLink(page, main.name)).toHaveAttribute("aria-current", "page");

  const other = await createChannel(page, first, `zweiter-${unique()}`);
  await openConversation(page, other.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, other.id));

  // Aus einem anderen Space zurück, steht die Seite wieder dort.
  const second = await createSpace(page);
  const secondMain = await mainChannel(page, second);
  await expect(page).toHaveURL(conversationUrl(second.slug, secondMain.id));
  await railItem(page, first.slug).click();
  await expectInSpace(page, first);
  await expectConversation(page, other.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, other.id));
  await expect(conversationLink(page, other.name)).toHaveAttribute("aria-current", "page");

  // Auch über die Startadresse und nach dem Neuladen.
  await page.goto("/");
  await expectInSpace(page, first);
  await expectConversation(page, other.name);
  await expect(page).toHaveURL(conversationUrl(first.slug, other.id));

  // Der andere Space hat seine eigene Erinnerung.
  await railItem(page, second.slug).click();
  await expectInSpace(page, second);
  await expect(page).toHaveURL(conversationUrl(second.slug, secondMain.id));
});

test("ein Permalink öffnet den Verlauf an seiner Nachricht", async ({ page, newSession, context, baseURL, guard }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben ist im Space, aber nicht in der Konversation: Was Anna schreibt, bleibt für ihn ungelesen.
  await openView(bensPage, "members");
  const posted = await postMessages(page, main, numbered(120));
  const target = posted[19];
  const last = posted[119];
  if (target === undefined || last === undefined) {
    throw new Error("die Nachrichten wurden nicht angelegt");
  }
  await expect(bodyAt(page, 120)).toHaveText("Nachricht 120");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "120");

  // „Link kopieren“ legt die Adresse in die Zwischenablage, die der Server der Nachricht gibt.
  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    baseURL === undefined ? {} : { origin: baseURL },
  );
  await openMessageMenu(page, messageAt(page, 120));
  await page.getByTestId("message-copy-link").click();
  await expect(page.getByTestId("toast-link-copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(last.permalink);

  // Was die Seite hinter dem Geladenen nachlädt, hält der Test an.
  const newer: string[] = [];
  bensPage.on("request", (request) => {
    const url = new URL(request.url());
    if (MESSAGE_LIST_PATH.test(url.pathname) && url.searchParams.has("after")) {
      newer.push(url.search);
    }
  });
  const releaseNewer = await holdReads(bensPage, MESSAGE_LIST_PATH, (url) => url.searchParams.has("after"));

  // Ben öffnet den Link zu einer Nachricht weit vor dem Ende: Sie steht im Blick und ist kurz hervorgehoben.
  await bensPage.goto(target.permalink);
  await expectConversation(bensPage, main.name);
  const anchor = messageAt(bensPage, 20);
  await expect(anchor).toBeInViewport();
  await expect(anchor).toHaveAttribute("data-anchor", "true");
  await expect(anchor).toHaveAttribute("data-highlighted", "true");
  await expect(bodyAt(bensPage, 20)).toHaveText("Nachricht 20");
  // Geladen ist der Ausschnitt um die Nachricht, nicht das Ende.
  await expect(history(bensPage)).toHaveAttribute("data-at-end", "false");
  await expect(messageAt(bensPage, 120)).toHaveCount(0);
  // Die Hervorhebung vergeht, die Stelle bleibt.
  await expect(anchor).toHaveAttribute("data-highlighted", "false");
  await expect(anchor).toBeInViewport();

  // Gelesen ist damit nichts: Das Ende der Konversation hat Ben nicht gesehen.
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "120");

  // Ein Stück weiter unten lädt die Seite nach, was auf das Geladene folgt.
  await bensPage.getByTestId("history-scroller").hover();
  await bensPage.mouse.wheel(0, 100);
  await expect(bensPage.getByTestId("history-loading-newer")).toBeVisible();
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "false");

  // „Neue Nachrichten“ führt ans Ende der Konversation, auch während dieses Nachladen noch läuft; dort ist alles gelesen.
  await bensPage.getByTestId("new-messages").click();
  await expect(messageAt(bensPage, 120)).toBeInViewport();
  await expect(history(bensPage)).toHaveAttribute("data-at-bottom", "true");
  await expect(history(bensPage)).toHaveAttribute("data-first-seq", "71");
  await expect(bensPage.getByTestId("history-loading-newer")).toHaveCount(0);
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
  await expect(bensPage.getByTestId("new-messages")).toHaveCount(0);
  expect(await readState(bensPage, main)).toEqual({ lastReadSeq: 120, unreadCount: 0 });
  // Der Sprung hat das Nachladen abgelöst: Ein zweites ging nicht hinaus, und seine Antwort stellt den alten Ausschnitt nicht wieder her.
  expect(newer).toHaveLength(1);
  await releaseNewer();
  await postMessages(page, main, ["Noch eine"]);
  await expect(bodyAt(bensPage, 121)).toHaveText("Noch eine");
  await expect(messageAt(bensPage, 121)).toBeInViewport();
  await expect(history(bensPage)).toHaveAttribute("data-first-seq", "71");
  expect(newer).toHaveLength(1);

  // Ein Link zu einer Nachricht, die es nicht gibt, führt auf „nicht gefunden“ statt in den Verlauf.
  guard.allowStatus(404, MESSAGE_PATH);
  await bensPage.goto(target.permalink.replace(target.id, randomUUID()));
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  await expect(bensPage.getByTestId("message-history")).toHaveCount(0);
  guard.allowStatus(400, MESSAGE_PATH);
  await bensPage.goto(target.permalink.replace(target.id, "keine-kennung"));
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  await expect(bensPage.getByTestId("message-history")).toHaveCount(0);
});

test("ein langer Verlauf lädt nach oben nach und hält dabei die Stelle", async ({ page, newSession, guard }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, numbered(150));
  await page.reload();
  await expectConversation(page, main.name);
  const view = history(page);

  // Geöffnet am Ende: die jüngste Seite, die letzte Nachricht im Blick.
  await expect(view).toHaveAttribute("data-first-seq", "101");
  await expect(view).toHaveAttribute("data-last-seq", "150");
  await expect(view).toHaveAttribute("data-at-bottom", "true");
  await expect(messageAt(page, 150)).toBeInViewport();
  await expect(page.getByTestId("history-start")).toHaveCount(0);

  // Am oberen Rand lädt die Seite nach. Die Antwort hält der Test an und merkt sich, wo die oberste Nachricht steht.
  const release = await holdReads(page, MESSAGE_LIST_PATH);
  await page.getByTestId("history-scroller").hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByTestId("history-loading-older")).toBeVisible();
  await expect(messageAt(page, 101)).toBeInViewport();
  // Die oberste Zeile trägt bis dahin Datum und Namen; gemessen wird deshalb an der Nachricht darunter.
  const before = await messageAt(page, 102).boundingBox();
  await release();
  await expect(view).toHaveAttribute("data-first-seq", "51");
  await expect(page.getByTestId("history-loading-older")).toHaveCount(0);
  // Sie steht danach, wo sie stand: Was dazukam, liegt darüber.
  await expect(messageAt(page, 101)).toBeInViewport();
  await expect
    .poll(async () => Math.abs(((await messageAt(page, 102).boundingBox())?.y ?? Number.NaN) - (before?.y ?? 0)))
    .toBeLessThanOrEqual(2);
  await expect(messageAt(page, 100)).toHaveAttribute("data-seq", "100");

  // Scheitert das Nachladen, steht der Fehler unter dem Verlauf, und was geladen ist, bleibt stehen.
  guard.allowStatus(500, MESSAGE_LIST_PATH);
  let failing = true;
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    async (route) => {
      if (failing && route.request().method() === "GET") {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      await route.fallback();
    },
  );
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByTestId("history-error")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("history-loading-older")).toHaveCount(0);
  await expect(view).toHaveAttribute("data-first-seq", "51");
  await expect(messageAt(page, 51)).toBeInViewport();
  // „Erneut versuchen“ holt die Seite, die fehlte.
  failing = false;
  await page.getByTestId("history-retry").click();
  await expect(view).toHaveAttribute("data-first-seq", "1");
  await expect(page.getByTestId("history-error")).toHaveCount(0);

  // Weiter bis zum Anfang der Unterhaltung.
  await expect(async () => {
    await page.mouse.wheel(0, -100_000);
    await expect(page.getByTestId("history-start")).toBeInViewport({ timeout: 1_000 });
  }).toPass();
  await expect(view).toHaveAttribute("data-first-seq", "1");
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(bodyAt(page, 1)).toHaveText("Nachricht 1");
  // Im Dokument steht nur der Ausschnitt um das Sichtbare, lückenlos und in der Reihenfolge des Servers.
  const shown = await shownSeqs(page);
  expect(shown.length).toBeLessThan(150);
  expect(shown).toEqual(shown.map((_, index) => index + 1));

  // Kommt jetzt etwas Neues, bleibt die Stelle; die Schaltfläche führt ans Ende, und dort ist es gelesen.
  await postMessages(bensPage, main, ["Von Ben"]);
  await expect(page.getByTestId("new-messages")).toBeVisible();
  await expect(messageAt(page, 1)).toBeInViewport();
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "1");
  await page.getByTestId("new-messages").click();
  await expect(messageAt(page, 151)).toBeInViewport();
  await expect(bodyAt(page, 151)).toHaveText("Von Ben");
  await expect(view).toHaveAttribute("data-at-bottom", "true");
  await expect(conversationLink(page, main.name)).toHaveAttribute("data-unread", "0");
});

test("eine Bearbeitung, die eintrifft, während die Seite mit ihrer Nachricht lädt, steht danach im Verlauf", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Anna schreibt selbst: Ihr Verlauf öffnet danach am Ende.
  const posted = await postMessages(page, main, numbered(120));
  const changing = posted[68];
  if (changing === undefined) {
    throw new Error("die Nachrichten wurden nicht angelegt");
  }
  expect(changing.seq).toBe(69);
  await page.reload();
  await expectConversation(page, main.name);
  const view = history(page);
  await expect(view).toHaveAttribute("data-first-seq", "71");
  await expect(view).toHaveAttribute("data-at-bottom", "true");

  // Sie blättert zurück. Die ältere Seite hat der Server schon beantwortet, als sie auf einem anderen Gerät eine ihrer Nachrichten ändert.
  const held = await holdResponses(page, MESSAGE_LIST_PATH);
  await page.getByTestId("history-scroller").hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByTestId("history-loading-older")).toBeVisible();
  await expect.poll(() => held.waiting()).toBeGreaterThan(0);
  await editMessage(page, main, changing, "Nachricht 69, geändert");
  // Events derselben Konversation kommen in ihrer Reihenfolge an: Ist die neue Nachricht da, war es die Änderung auch.
  await postMessages(bensPage, main, ["Marke"]);
  await expect(page.getByTestId("new-messages")).toBeVisible();
  await held.release();

  // Die Seite von vorher bringt den alten Text; die Änderung steht trotzdem da.
  await expect(view).toHaveAttribute("data-first-seq", "21");
  await expect(async () => {
    await page.mouse.wheel(0, -200);
    await expect(messageAt(page, 69)).toBeInViewport({ timeout: 1_000 });
  }).toPass();
  await expect(bodyAt(page, 69)).toHaveText("Nachricht 69, geändert");
});

test("eine Bearbeitung, die eintrifft, während der Verlauf zum ersten Mal lädt, steht danach im Verlauf", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`);
  await joinChannel(bensPage, space, open);
  const [changing] = await postMessages(page, open, ["erste Fassung"]);
  if (changing === undefined) {
    throw new Error("die Nachricht wurde nicht angelegt");
  }
  const link = conversationLink(bensPage, open.name);
  await expect(link).toHaveAttribute("data-unread", "1");

  // Ben öffnet den Channel zum ersten Mal. Den Verlauf haben Loader und Ansicht (siehe unten) beim Server schon abgefragt, als Anna ihre Nachricht ändert.
  const held = await holdResponses(bensPage, MESSAGE_LIST_PATH);
  await link.click();
  await expect.poll(() => held.waiting()).toBeGreaterThanOrEqual(2);
  await editMessage(page, open, changing, "zweite Fassung");
  // Events derselben Konversation kommen in ihrer Reihenfolge an: Zählt die Seitenleiste die neue Nachricht, war die Änderung auch da.
  await postMessages(page, open, ["Marke"]);
  await expect(link).toHaveAttribute("data-unread", "2");
  await held.release();

  // Die Antwort von vorher bringt den alten Text; die Änderung steht trotzdem da.
  await expectConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 2)).toHaveText("Marke");
  await expect(bodyAt(bensPage, 1)).toHaveText("zweite Fassung");
});

test("was in einem Channel geschah, bevor die Verbindung ihm folgte, steht im gezeigten Verlauf, sobald die Seite von ihren Konversationen hört", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const open = await createChannel(page, space, `offen-${unique()}`);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  const [changing] = await postMessages(page, open, ["erste Fassung"]);
  if (changing === undefined) {
    throw new Error("die Nachricht wurde nicht angelegt");
  }
  // Bens Verbindung folgt dem Channel erst nach der Bearbeitung: Das Event dazu entgeht seiner Seite.
  await loseEvents(bensPage, "message.updated");
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await joinChannel(bensPage, space, open);
  await openConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("erste Fassung");
  await editMessage(page, open, changing, "zweite Fassung");
  await postMessages(page, open, ["Marke"]);
  await expect(bodyAt(bensPage, 2)).toHaveText("Marke");
  await expect(bodyAt(bensPage, 1)).toHaveText("erste Fassung");

  // Das Event, das ihm andere Konversationen meldet, kommt an, sobald die Verbindung ihnen folgt: Der gezeigte Verlauf lädt neu.
  await addToChannel(page, closed, bensId);
  await expect(conversationLink(bensPage, closed.name)).toBeVisible();
  await expect(bodyAt(bensPage, 1)).toHaveText("zweite Fassung");
});

test("ein Verlauf, der noch lädt, als die Seite von ihren Konversationen hört, lädt neu, sobald er zu sehen ist", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const open = await createChannel(page, space, `offen-${unique()}`);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  const [changing] = await postMessages(page, open, ["erste Fassung"]);
  if (changing === undefined) {
    throw new Error("die Nachricht wurde nicht angelegt");
  }
  // Bens Verbindung folgt dem Channel erst nach der Bearbeitung: Das Event dazu entgeht seiner Seite.
  await loseEvents(bensPage, "message.updated");
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await joinChannel(bensPage, space, open);
  const link = conversationLink(bensPage, open.name);
  await expect(link).toBeVisible();

  // Er öffnet den Channel zum ersten Mal. Den Verlauf holt erst der Loader; wartet der länger als bis zur Ansicht (`defaultPendingMs`), holt sie ihre Seite selbst, am Cache vorbei. Beide Antworten sind gegeben, aber noch nicht da und noch nicht zu sehen, als Anna ihre Nachricht ändert und ihn in einen weiteren Channel aufnimmt.
  const held = await holdResponses(bensPage, MESSAGE_LIST_PATH);
  await link.click();
  await expect.poll(() => held.waiting()).toBeGreaterThanOrEqual(2);
  await editMessage(page, open, changing, "zweite Fassung");
  await addToChannel(page, closed, bensId);
  // Steht der neue Channel in der Seitenleiste, hat die Seite von ihren Konversationen gehört.
  await expect(conversationLink(bensPage, closed.name)).toBeVisible();
  await held.release();

  // Die Antwort von vorher bringt den alten Text; mit dem Erscheinen lädt der Verlauf neu.
  await expectConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("zweite Fassung");
});

test("lässt sich die Konversation zur Adresse nicht laden, trägt das Fenster den Titel des Fehlers", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`);
  await openConversation(page, open.name);
  const openPath = new URL(page.url()).pathname;

  // Ben gehört dem Channel nicht an: Seine Seite fragt einzeln nach ihm. Ein Fehler, den sie nicht von selbst wiederholt; React meldet, was die Ansicht abfängt, in der Konsole.
  guard.allowStatus(403, CONVERSATION_PATH);
  guard.allowConsole(/^ApiError: forbidden/);
  await bensPage.route(
    (url) => CONVERSATION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(403, "forbidden")),
  );
  await bensPage.goto(openPath);
  await expect(bensPage.getByTestId("conversation").getByTestId("error-panel")).toHaveAttribute(
    "data-code",
    "forbidden",
  );
  // Vor dem Namen des Space steht der Fehler, nicht nichts und nicht der Titel einer Ansicht davor.
  await expect(bensPage).toHaveTitle(new RegExp(`^.+ · ${space.name} · Nacho$`));
});

test("scheitert das Senden, bleibt die Nachricht stehen und geht mit „Erneut versuchen“ genau einmal hinaus", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Ohne Events: Was der Server schon hat, erfährt die Seite nur aus seinen Antworten.
  await muteEvents(page);
  await page.reload();
  await expectConversation(page, main.name);

  // Der erste Versuch kommt nicht hinaus. Der zweite erreicht den Server, aber seine Antwort geht verloren.
  guard.allowConsole(/net::ERR_FAILED/);
  const fates = ["lost-request", "lost-response", "arrives", "lost-request"];
  let attempts = 0;
  // So viele gescheiterte Versuche sind dem Browser gemeldet; bei einer verlorenen Antwort hat der Server dann schon gespeichert.
  let reported = 0;
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      const fate = fates[attempts] ?? "arrives";
      attempts += 1;
      if (fate === "arrives") {
        await route.fallback();
        return;
      }
      if (fate === "lost-response") {
        await route.fetch();
      }
      await route.abort("failed");
      reported += 1;
    },
  );
  const input = page.getByTestId("composer-input");
  const outgoing = page.getByTestId("outgoing-message");
  await input.fill("Kommt an");
  await input.press("Enter");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await expect(outgoing.getByTestId("message-body")).toHaveText("Kommt an");
  await expect(outgoing.getByRole("alert")).toBeVisible();
  // Der Text steht im Verlauf, nicht mehr im Feld.
  await expect(input).toHaveValue("");
  await expect(page.getByTestId("message")).toHaveCount(0);

  // Die Nachricht gilt noch vom ersten Versuch her als gescheitert: Erst die gemeldete zweite Absage sagt, dass der Server sie hat.
  await outgoing.getByTestId("outgoing-retry").click();
  await expect.poll(() => reported).toBe(2);
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  expect(attempts).toBe(2);
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Der dritte Versuch trägt dieselbe Kennung: Der Server antwortet mit der Nachricht, die er schon hat.
  await outgoing.getByTestId("outgoing-retry").click();
  await expect(bodyAt(page, 1)).toHaveText("Kommt an");
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(outgoing).toHaveCount(0);
  await expect(page.getByTestId("message")).toHaveCount(1);
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Verwerfen nimmt eine gescheiterte Nachricht aus dem Verlauf, ohne sie zu senden.
  await input.fill("Wird verworfen");
  await input.press("Enter");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await outgoing.getByTestId("outgoing-discard").click();
  await expect(outgoing).toHaveCount(0);
  await expect(page.getByTestId("message")).toHaveCount(1);

  await page.reload();
  await expectConversation(page, main.name);
  await expect(bodies(page)).toHaveText(["Kommt an"]);
  await expect(outgoing).toHaveCount(0);
  expect(await storedMessages(page, main)).toHaveLength(1);
});

test("kam eine Nachricht trotz des Fehlers an, ist ihr gescheiterter Eintrag erledigt, sobald der Verlauf sie bringt", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Ohne Events: Was der Server schon hat, erfährt die Seite nur aus seinen Antworten.
  const caughtUp = await muteEvents(page);
  await page.reload();
  await expectConversation(page, main.name);
  // Auch nicht aus einer, die noch vom Laden der Seite unterwegs ist.
  await caughtUp();

  // Die erste Nachricht erreicht den Server, seine Antwort geht verloren.
  guard.allowConsole(/net::ERR_FAILED/);
  let lost = false;
  await page.route(
    (url) => MESSAGE_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST" || lost) {
        await route.fallback();
        return;
      }
      lost = true;
      await route.fetch();
      await route.abort("failed");
    },
  );
  const input = page.getByTestId("composer-input");
  const outgoing = page.getByTestId("outgoing-message");
  await input.fill("Kam doch an");
  await input.press("Enter");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  expect(await storedMessages(page, main)).toHaveLength(1);

  // Die nächste schließt nicht an das Geladene an: Der Verlauf lädt neu und bringt die erste mit. Sie steht einmal da, bestätigt.
  await input.fill("Zweite");
  await input.press("Enter");
  await expect(bodies(page)).toHaveText(["Kam doch an", "Zweite"]);
  await expect(messageAt(page, 1)).toHaveAttribute("data-own", "true");
  await expect(outgoing).toHaveCount(0);
});

test("nach einer unterbrochenen Verbindung ist der Verlauf wieder vollständig", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Ein zweiter Channel, den Ben nicht offen hat: Auch sein Zähler muss nach dem Abriss stimmen.
  const other = await createChannel(page, space, `nebenan-${unique()}`);
  await joinChannel(bensPage, space, other);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "0");
  await sendMessage(page, "vor dem Abriss");
  await expect(bodyAt(bensPage, 1)).toHaveText("vor dem Abriss");

  // Bens Verbindung läuft ab dem Neuladen über den Test, der sie kappt.
  const line = await controlEvents(bensPage);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await line.cut();
  await expect(bensPage.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");

  // Was jetzt geschieht, hört Ben nicht.
  await sendMessage(page, "währenddessen eins");
  await sendMessage(page, "währenddessen zwei");
  await postMessages(page, other, ["nebenan"]);

  // Steht die Verbindung wieder, lädt die Seite nach, was fehlt.
  line.restore();
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open", { timeout: 30_000 });
  await expect(bodies(bensPage)).toHaveText(["vor dem Abriss", "währenddessen eins", "währenddessen zwei"]);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "1");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");

  // Und Neues kommt wieder von selbst, jede Nachricht einmal.
  await sendMessage(page, "danach");
  await expect(bodyAt(bensPage, 4)).toHaveText("danach");
  await expect(bensPage.getByTestId("message")).toHaveCount(4);
});

test("was zwischen dem Start und dem Aufbau der Echtzeit-Verbindung geschieht, holt die Seite einmal nach", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  // Ben gehört noch einem Space an, der in der Liste seiner Spaces vor diesem steht.
  const id = unique();
  const elsewhere = await createSpace(bensPage, { name: `Aaa ${id}`, slug: `e2e-aaa-${id}` });
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  // Ein zweiter Channel, den Ben nicht offen hat: Auch sein Zähler muss danach stimmen.
  const other = await createChannel(page, space, `nebenan-${unique()}`);
  await joinChannel(bensPage, space, other);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "0");
  const [first] = await postMessages(page, main, ["vor dem Start"]);
  if (first === undefined) {
    throw new Error("die Nachricht wurde nicht angelegt");
  }
  await expect(bodyAt(page, 1)).toHaveText("vor dem Start");
  await expect(bodyAt(bensPage, 1)).toHaveText("vor dem Start");

  // Bens Verbindung kommt ab dem Neuladen erst zustande, wenn der Test sie lässt.
  let connect = () => {};
  const waiting = new Promise<void>((resolve) => {
    connect = resolve;
  });
  await bensPage.routeWebSocket(/\/ws$/, async (socket) => {
    await waiting;
    socket.connectToServer();
  });
  // Für welchen Space der Start die Konversationen mitbringen soll.
  const starts: (string | null)[] = [];
  bensPage.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/bootstrap") {
      starts.push(url.searchParams.get("spaceId"));
    }
  });
  await bensPage.reload();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(main.name);
  await expect(history(bensPage)).toHaveAttribute("data-ready", "true");
  await expect(bodies(bensPage)).toHaveText(["vor dem Start"]);
  await expect(bensPage.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");
  expect(starts).toEqual([main.spaceId]);
  // Ben sieht kurz in den anderen Space und kommt zurück: Die Seite kennt jetzt die Konversationen beider.
  await railItem(bensPage, elsewhere.slug).click();
  await expectInSpace(bensPage, elsewhere);
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(main.name);
  await expect(history(bensPage)).toHaveAttribute("data-ready", "true");
  await expect(bodies(bensPage)).toHaveText(["vor dem Start"]);

  // Der Start hat geantwortet, die Verbindung steht noch nicht: Was jetzt geschieht, hört Ben nicht.
  await sendMessage(page, "in der Lücke");
  await postMessages(page, other, ["nebenan"]);
  await editMessage(page, main, first, "vor dem Start, dann geändert");
  await expect(bodyAt(page, 1)).toHaveText("vor dem Start, dann geändert");
  await expect(bodies(bensPage)).toHaveText(["vor dem Start"]);
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "0");

  // Mit dem ersten Gruß der Verbindung holt die Seite nach, was fehlt: mit einem Aufruf, demselben wie beim Start, für den Space, den sie zeigt.
  connect();
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  // Auch die Bearbeitung, die keine Liste und kein Zähler verrät: Der Verlauf, der zu sehen ist, lädt neu.
  await expect(bodies(bensPage)).toHaveText(["vor dem Start, dann geändert", "in der Lücke"]);
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-edited", "true");
  await expect(conversationLink(bensPage, other.name)).toHaveAttribute("data-unread", "1");
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-unread", "0");
  expect(starts).toEqual([main.spaceId, main.spaceId]);

  // Und Neues kommt von selbst, jede Nachricht einmal; nachgeholt wird nur dieses eine Mal.
  await sendMessage(page, "danach");
  await expect(bodyAt(bensPage, 3)).toHaveText("danach");
  await expect(bensPage.getByTestId("message")).toHaveCount(3);
  expect(starts).toHaveLength(2);
});

test("einem öffentlichen Channel tritt bei, wer seine Adresse öffnet; ein privater bleibt verborgen", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`, { description: "Worum es hier geht" });
  const closed = await createChannel(page, space, `privat-${unique()}`, { private: true });
  await openConversation(page, closed.name);
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  const closedPath = new URL(page.url()).pathname;
  await openConversation(page, open.name);
  const openPath = new URL(page.url()).pathname;
  await sendMessage(page, "Schon vor dem Beitritt da");

  // Ben gehört keinem der beiden an: In seiner Seitenleiste steht nur der Haupt-Channel.
  await expect(conversationLink(bensPage, main.name)).toBeVisible();
  await expect(bensPage.getByTestId("conversation-link")).toHaveCount(1);

  // Der öffentliche zeigt, worum es geht, aber weder Verlauf noch Eingabefeld.
  await bensPage.goto(openPath);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(open.name);
  await expect(bensPage.getByTestId("join-channel-description")).toHaveText("Worum es hier geht");
  await expect(bensPage.getByTestId("message-history")).toHaveCount(0);
  await expect(bensPage.getByTestId("composer")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-link")).toHaveCount(1);

  await bensPage.getByTestId("join-channel-submit").click();
  await expectConversation(bensPage, open.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Schon vor dem Beitritt da");
  await expect(conversationLink(bensPage, open.name)).toHaveAttribute("aria-current", "page");
  await expect(bensPage.getByTestId("composer-input")).toBeVisible();
  // Anna sieht ohne Neuladen, dass der Channel ein Mitglied mehr hat, und liest, was Ben schreibt.
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await sendMessage(bensPage, "Jetzt bin ich dabei");
  await expect(bodyAt(page, 2)).toHaveText("Jetzt bin ich dabei");

  // Den privaten gibt es für Ben nicht.
  guard.allowStatus(404, CONVERSATION_PATH);
  await bensPage.goto(closedPath);
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  await expect(bensPage.getByTestId("join-channel")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-name")).toHaveCount(0);
  const hidden = await bensPage.getByTestId("not-found").innerText();
  // Die Ansicht ist dieselbe wie unter einer Adresse, hinter der nie etwas stand: Ob es den Channel gibt, verrät sie nicht.
  await bensPage.goto(closedPath.replace(/[^/]+$/, randomUUID()));
  await expect(bensPage.getByTestId("not-found")).toBeVisible();
  expect(await bensPage.getByTestId("not-found").innerText()).toBe(hidden);
  await expect(bensPage).toHaveTitle(/Nacho/);
});

test("ein archivierter Channel lässt sich lesen, nimmt aber nichts mehr an", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `archiv-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(page, "Noch schnell");
  // Erst wenn sie bei Ben steht, kennt sein Verlauf den Platz für die eigene.
  await expect(bodyAt(bensPage, 1)).toHaveText("Noch schnell");
  await sendMessage(bensPage, "Ich auch");
  await expect(bodyAt(page, 2)).toHaveText("Ich auch");
  await expect(page.getByTestId("composer-input")).toBeVisible();

  // Anna archiviert, während beide den Channel offen haben.
  await archiveChannel(page, channel);
  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("archived-notice")).toBeVisible();
    await expect(view.getByTestId("composer")).toHaveCount(0);
    await expect(view.getByTestId("conversation-archived")).toBeVisible();
    await expect(conversationLink(view, channel.name)).toHaveAttribute("data-archived", "true");
    // Der Verlauf bleibt lesbar.
    await expect(bodies(view)).toHaveText(["Noch schnell", "Ich auch"]);
  }

  // An den Nachrichten bleibt nur, was sie nicht ändert: auch an der eigenen und auch für die Ownerin.
  for (const seq of [1, 2]) {
    await openMessageMenu(page, messageAt(page, seq));
    await expect(page.getByTestId("message-copy-link")).toBeVisible();
    await expect(page.getByTestId("message-mark-unread")).toBeVisible();
    await expect(page.getByTestId("message-edit")).toHaveCount(0);
    await expect(page.getByTestId("message-delete")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("message-menu-content")).toHaveCount(0);
  }

  // Der Lesestand gehört der Person, nicht dem Channel: Als ungelesen markieren lässt sich auch hier.
  const link = conversationLink(bensPage, channel.name);
  await expect(link).toHaveAttribute("data-unread", "0");
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(rowOf(bensPage, bensPage.getByTestId("unread-divider")).getByTestId("message")).toHaveAttribute(
    "data-seq",
    "1",
  );
  expect(await readState(bensPage, channel)).toEqual({ lastReadSeq: 0, unreadCount: 2 });
});

test("eine Direktnachricht heißt nach dem Gegenüber und zählt Ungelesenes wie ein Channel", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  await openDirect(page, space, [await ownMemberId(bensPage, space)]);

  // Bei Anna steht sie ohne Neuladen unter Bens Namen.
  const annasLink = conversationLink(page, ben.name);
  await expect(annasLink).toHaveAttribute("data-kind", "dm");
  await expect(page.getByTestId("direct-list").getByTestId("conversation-link")).toHaveCount(1);
  await openConversation(page, ben.name);
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "dm");
  await expect(page).toHaveTitle(`${ben.name} · ${space.name} · Nacho`);
  await sendMessage(page, "Unter vier Augen");

  // Bei Ben unter Annas, mit dem Zähler.
  const bensLink = conversationLink(bensPage, anna.name);
  await expect(bensLink).toHaveAttribute("data-kind", "dm");
  await expect(bensLink).toHaveAttribute("data-unread", "1");
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-unread", "1");
  await openConversation(bensPage, anna.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Unter vier Augen");
  await expect(bensLink).toHaveAttribute("data-unread", "0");
  await sendMessage(bensPage, "Hallo zurück");
  await expect(bodyAt(page, 2)).toHaveText("Hallo zurück");
});
