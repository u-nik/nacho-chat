import type { Locator, Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility.ts";
import { addMember, openView, signUp } from "./support/app.ts";
import {
  type Conversation,
  call,
  conversationLink,
  createChannel,
  history,
  joinChannel,
  messageAt,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { attach, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

const OPENING_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages\/[^/]+\/opening$/;

/** Lets the Space have messages that delete themselves, as its owner does it in the settings. */
async function allowSelfDeleting(owner: Page, spaceId: string, allowed = true): Promise<void> {
  const { etag } = await call<{ etag: string }>(owner, "GET", `/api/v1/spaces/${spaceId}`);
  await call(owner, "PATCH", `/api/v1/spaces/${spaceId}`, { settings: { selfDeletingMessages: allowed } }, etag);
}

function button(page: Page): Locator {
  return page.getByTestId("composer-self-deleting");
}

/** Makes the next message one that deletes itself, readable for so many seconds once opened. */
async function chooseTime(page: Page, seconds: number): Promise<void> {
  await button(page).click();
  await page.locator(`[data-testid="self-deleting-time"][data-seconds="${seconds}"]`).click();
  await expect(page.getByTestId("composer-self-deleting-notice")).toBeVisible();
}

/** Sends one through the composer; returns it as its author sees it once the server has it. */
async function sendCovered(page: Page, text: string, seconds = 600): Promise<Locator> {
  const before = Number(await history(page).getAttribute("data-last-seq"));
  await chooseTime(page, seconds);
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-input").press("Enter");
  const message = messageAt(page, before + 1);
  await expect(message.getByTestId("self-deleting")).toHaveAttribute("data-standing", "author");
  await expect(page.getByTestId("outgoing-message")).toHaveCount(0);
  return message;
}

/** The same through the API, for what is not about the composer. */
async function postCovered(page: Page, conversation: Conversation, body: string, readableSeconds: number) {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/messages`;
  return call<{ id: string; seq: number }>(page, "POST", path, {
    clientId: crypto.randomUUID(),
    body,
    selfDeleting: { readableSeconds },
  });
}

/** Where the page still has the text: in the document or in what the browser stores for it. */
async function tracesOf(page: Page, text: string): Promise<string[]> {
  return page.evaluate(async (wanted) => {
    const found: string[] = [];
    const look = (place: string, content: string | null) => {
      if (content?.includes(wanted)) {
        found.push(place);
      }
    };
    look("document", document.documentElement.outerHTML);
    for (const [name, storage] of Object.entries({ localStorage, sessionStorage })) {
      look(name, JSON.stringify({ ...storage }));
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        look(`cache ${name}`, request.url + ((await (await cache.match(request))?.text()) ?? ""));
      }
    }
    for (const { name } of await indexedDB.databases()) {
      if (name === undefined) {
        continue;
      }
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of database.objectStoreNames) {
        const values = await new Promise<unknown[]>((resolve, reject) => {
          const request = database.transaction(store).objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        look(`database ${name}`, JSON.stringify(values));
      }
      database.close();
    }
    return found;
  }, text);
}

test("a message stays covered until it is opened and is gone a minute later, across a reload", async ({
  page,
  newSession,
}) => {
  // The time runs on the server: the test waits for the minute.
  test.setTimeout(180_000);
  const { anna, bensPage, main } = await spaceWithTwo(page, newSession);
  await expect(button(page)).toHaveCount(0);

  // An owner allows it in the settings of the Space, and the button is there for everybody at once.
  await openView(page, "settings");
  await expect(page.getByTestId("setting-selfDeletingMessages")).toHaveAttribute("aria-checked", "false");
  await page.getByTestId("setting-selfDeletingMessages").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(button(bensPage)).toBeVisible();
  await page.getByTestId("space-audit-log-link").click();
  await expect(page.locator('[data-action="space.updated"]').getByTestId("audit-entry-text")).toContainText(
    "Selbstlöschende Nachrichten",
  );

  await openConversation(page, main.name);
  const secret = "Der Türcode ist 4711-geheim";
  const own = await sendCovered(page, secret, 60);
  // The composer is back to an ordinary message, and the author has the text a click away.
  await expect(button(page)).toHaveAttribute("data-on", "false");
  await expect(page.getByTestId("composer-self-deleting-notice")).toHaveCount(0);
  await expect(own.getByTestId("self-deleting-count")).toHaveText("Geöffnet von 0 von 1 Person.");
  await expect(own.getByTestId("self-deleting-ends")).toContainText("Spätestens für alle weg");
  expect(await tracesOf(page, secret)).toEqual([]);

  // Ben sees who sent it and that it deletes itself, not what it says; looking at it opens nothing.
  const covered = messageAt(bensPage, 1);
  await expect(covered.getByTestId("message-author")).toHaveText(anna.name);
  await expect(covered.getByTestId("self-deleting")).toHaveAttribute("data-state", "covered");
  await expect(covered).toContainText("Sobald du sie öffnest, kannst du sie 1 Minute lang lesen.");
  expect(await tracesOf(bensPage, "4711-geheim")).toEqual([]);
  await expect(own.getByTestId("self-deleting-count")).toHaveAttribute("data-opened", "0");

  await covered.getByTestId("self-deleting-open").click();
  await expect(covered.getByTestId("message-body")).toHaveText(secret);
  await expect(covered.getByTestId("self-deleting-left")).toHaveText(/^Noch (1 Minute|\d+ Sekunden)$/);
  await expect(own.getByTestId("self-deleting-count")).toHaveText("Geöffnet von 1 von 1 Person.");
  // Only in the document, for as long as it shows.
  expect(await tracesOf(bensPage, "4711-geheim")).toEqual(["document"]);

  // After a reload the text is covered again, but the time has gone on.
  await expect(covered.getByTestId("self-deleting-left")).toHaveText(/^Noch [1-4]\d Sekunden$/, { timeout: 20_000 });
  await bensPage.reload();
  await expect(covered.getByTestId("self-deleting")).toHaveAttribute("data-state", "opened");
  await expect(covered.getByTestId("self-deleting-left")).toHaveText(/^Noch [1-4]?\d Sekunden$/);
  expect(await tracesOf(bensPage, "4711-geheim")).toEqual([]);
  await covered.getByTestId("self-deleting-open").click();
  await expect(covered.getByTestId("message-body")).toHaveText(secret);

  // Nobody does anything: the text goes from the open page, and as everybody has had their time, for everybody.
  await expect(covered.getByTestId("message-body")).toHaveCount(0, { timeout: 60_000 });
  expect(await tracesOf(bensPage, "4711-geheim")).toEqual([]);
  await expect(covered).toHaveAttribute("data-deleted", "true", { timeout: 30_000 });
  await expect(own).toHaveAttribute("data-deleted", "true");
  expect(await tracesOf(page, "4711-geheim")).toEqual([]);
  // The server has nothing left either.
  await bensPage.reload();
  await expect(covered).toHaveAttribute("data-deleted", "true");
});

test("the text leaves the open page by itself, and screen readers hear the time at the start, near the end and at the end", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  await bensPage.clock.install();
  await bensPage.reload();
  await postCovered(page, main, "Das WLAN heißt **Taco**, Kanal $$x^2$$", 600);
  const message = messageAt(bensPage, 1);
  const box = message.getByTestId("self-deleting");
  const heard = message.getByTestId("self-deleting-heard");
  await expect(heard).toHaveText("");
  await message.getByTestId("self-deleting-open").click();
  await expect(message.getByTestId("message-body").locator("strong")).toHaveText("Taco");
  await expect(message.getByTestId("formula")).toHaveAttribute("data-formula", "drawn");
  await expect(heard).toHaveText("Noch 10 Minuten");

  // The time that shows runs; what is read out does not.
  await bensPage.clock.fastForward("05:01");
  await expect(message.getByTestId("self-deleting-left")).toHaveText("Noch 5 Minuten");
  await expect(heard).toHaveText("Noch 10 Minuten");
  await bensPage.clock.fastForward("04:40");
  await expect(heard).toHaveText("Noch 20 Sekunden");
  await expect(message.getByTestId("message-body")).toBeVisible();
  await bensPage.clock.fastForward("00:20");
  await expect(box).toHaveAttribute("data-state", "over");
  await expect(heard).toHaveText("Deine Zeit zum Lesen ist vorbei.");
  await expect(message.getByTestId("message-body")).toHaveCount(0);
  await expect(message.getByTestId("self-deleting-open")).toHaveCount(0);
  expect(await tracesOf(bensPage, "Taco")).toEqual([]);
});

test("everything works with the keyboard, and focus stays with the message", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  const input = page.getByTestId("composer-input");
  await expect(button(page)).toBeVisible();
  await input.focus();
  await page.keyboard.press("Tab");
  await expect(button(page)).toBeFocused();
  await expect(button(page)).toHaveAccessibleName("Selbstlöschende Nachricht");
  await page.keyboard.press("Enter");
  const menu = page.getByTestId("composer-self-deleting-content");
  await expect(menu.getByTestId("self-deleting-time")).toHaveText([
    "1 Minute",
    "10 MinutenEmpfohlen",
    "1 Stunde",
    "1 Tag",
  ]);
  await expect(menu.getByTestId("self-deleting-time").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByTestId("self-deleting-time").nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  // Writing goes on, and the field says what becomes of the text.
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleDescription(/löscht sich selbst.*10 Minuten.*Backup.*85 Tage/);
  await expect(button(page)).toHaveAccessibleName("Selbstlöschende Nachricht (10 Minuten)");
  // What begins with a slash is no command here.
  await page.keyboard.type("/geheim 4711");
  await expect(page.getByTestId("suggestions")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(messageAt(page, 1).getByTestId("self-deleting")).toBeVisible();
  await expect(input).toBeFocused();

  const message = messageAt(bensPage, 1);
  await message.getByTestId("self-deleting-open").focus();
  await bensPage.keyboard.press("Enter");
  await expect(message.getByTestId("message-body")).toHaveText("/geheim 4711");
  await expect(message.getByTestId("self-deleting")).toBeFocused();
});

test("a message that deletes itself takes text only, and nothing of it goes anywhere else", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  await expect(button(page)).toBeVisible();

  // With a file attached, the button says why it is off.
  await attach(page, [textFile("Notizen.txt", "Besprechung")]);
  await expect(button(page)).toBeDisabled();
  await expect(button(page)).toHaveAccessibleName("Selbstlöschende Nachricht (mit Dateien nicht möglich)");
  await pending(page, "Notizen.txt").getByTestId("pending-attachment-remove").click();
  await chooseTime(page, 600);
  await expect(page.getByTestId("composer-attach")).toBeDisabled();
  await expect(page.getByTestId("composer-attach")).toHaveAccessibleName(/mit einer selbstlöschenden Nachricht/);
  await expect(page.getByTestId("composer-record-audio")).toBeDisabled();
  const dropped = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["x"], "Plan.txt", { type: "text/plain" }));
    return transfer;
  });
  await page.getByTestId("composer").dispatchEvent("drop", { dataTransfer: dropped });
  await expect(page.getByTestId("refused-files").locator('[data-reason="text_only"]')).toContainText("Plan.txt");

  // The choice stays with the text while somebody looks elsewhere, and can be taken back.
  await page.getByTestId("composer-input").fill("Halb fertig");
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openConversation(page, ben.name);
  await expect(button(page)).toHaveAttribute("data-on", "false");
  await openConversation(page, main.name);
  await expect(page.getByTestId("composer-self-deleting-notice")).toBeVisible();
  await page.getByTestId("composer-self-deleting-off").click();
  await expect(button(page)).toHaveAttribute("data-on", "false");
  await expect(page.getByTestId("composer-attach")).toBeEnabled();
  await expectField(page.getByTestId("composer-input")).toHaveValue("Halb fertig");
  await page.getByTestId("composer-input").fill("");

  // Neither the author nor a reader finds in the menu what does not go with it; reactions do.
  const own = await sendCovered(page, "PIN 0815");
  await openMessageMenu(page, own);
  for (const entry of ["edit", "forward", "pin", "save", "remind", "reply-in-thread"]) {
    await expect(page.getByTestId(`message-${entry}`)).toHaveCount(0);
  }
  await expect(page.getByTestId("message-delete")).toBeVisible();
  await page.keyboard.press("Escape");
  const message = messageAt(bensPage, 1);
  await message.hover();
  await expect(message.getByTestId("message-thread")).toHaveCount(0);
  await expect(message.getByTestId("message-react")).toBeVisible();
  await openMessageMenu(bensPage, message);
  await expect(bensPage.getByTestId("message-copy-link")).toBeVisible();
  await expect(bensPage.getByTestId("message-mark-unread")).toBeVisible();
  for (const entry of ["forward", "pin", "save", "remind", "reply-in-thread"]) {
    await expect(bensPage.getByTestId(`message-${entry}`)).toHaveCount(0);
  }
  await bensPage.keyboard.press("Escape");

  // The list of direct messages names it instead of its text.
  await postCovered(page, direct, "PIN 0816", 600);
  await bensPage.getByTestId("nav-directs").click();
  await expect(bensPage.getByTestId("directs-text").first()).toContainText("Selbstlöschende Nachricht");
  expect(await tracesOf(bensPage, "PIN 08")).toEqual([]);
});

test("whoever joined later cannot open it, and without permission of the Space the button is gone", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  const plans = await createChannel(page, space, "planung");
  await joinChannel(bensPage, space, plans);
  await postCovered(page, plans, "Der Code ist 1234", 600);
  const carlasPage = await newSession();
  await signUp(carlasPage, newPerson());
  await addMember(page, carlasPage, space);
  await joinChannel(carlasPage, space, plans);

  await openConversation(carlasPage, "planung");
  const later = carlasPage.getByTestId("self-deleting");
  await expect(later).toHaveAttribute("data-standing", "outsider");
  await expect(later).toContainText("Nur wer beim Senden schon hier war, kann sie öffnen.");
  await expect(later.getByTestId("self-deleting-open")).toHaveCount(0);

  // The author learns how many have opened it, live, and not who.
  await openConversation(page, "planung");
  const own = page.getByTestId("self-deleting");
  await expect(own.getByTestId("self-deleting-count")).toHaveText("Geöffnet von 0 von 1 Person.");
  await openConversation(bensPage, "planung");
  await bensPage.getByTestId("self-deleting-open").click();
  await expect(own.getByTestId("self-deleting-count")).toHaveText("Geöffnet von 1 von 1 Person.");
  await own.getByTestId("self-deleting-open").click();
  await expect(own.getByTestId("message-body")).toHaveText("Der Code ist 1234");

  // An owner switches it off: nobody sends new ones, what is there runs out.
  await expect(button(bensPage)).toBeVisible();
  await allowSelfDeleting(page, main.spaceId, false);
  await expect(button(bensPage)).toHaveCount(0);
  await expect(bensPage.getByTestId("self-deleting").getByTestId("message-body")).toBeVisible();
});

test("a refusal to open says why, and trying again works", async ({ page, newSession, guard }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  await postCovered(page, main, "Der Code ist 1234", 600);
  const message = messageAt(bensPage, 1);
  guard.allowStatus(503, OPENING_PATH);
  await bensPage.route(
    (url) => OPENING_PATH.test(url.pathname),
    (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "temporarily_unavailable", message: "", requestId: "e2e" } }),
      }),
    { times: 1 },
  );
  await message.getByTestId("self-deleting-open").click();
  await expect(message.getByTestId("self-deleting-error")).toBeVisible();
  await message.getByTestId("self-deleting-open").click();
  await expect(message.getByTestId("message-body")).toHaveText("Der Code ist 1234");
  await expect(message.getByTestId("self-deleting-error")).toHaveCount(0);
});

test("the choice follows the text through a reload and into another tab, and the server's refusal says why", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  const input = page.getByTestId("composer-input");
  const notice = page.getByTestId("composer-self-deleting-notice");
  await chooseTime(page, 3600);
  await input.fill("//intern: 4711-geheim");
  await expect
    .poll(() => page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })))
    .toContain("4711-geheim");
  await page.reload();
  await expectField(input).toHaveValue("//intern: 4711-geheim");
  await expect(notice).toContainText("1 Stunde");
  // So does another tab, which finds the same text.
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await expectField(tab.getByTestId("composer-input")).toHaveValue("//intern: 4711-geheim");
  await expect(tab.getByTestId("composer-self-deleting-notice")).toContainText("1 Stunde");
  await tab.close();

  // An owner stops such messages while it is written: it does not go out in the open.
  await allowSelfDeleting(page, main.spaceId, false);
  await expect(notice).toBeVisible();
  guard.allowStatus(403, /\/messages$/);
  await input.press("Enter");
  const refused = page.getByTestId("outgoing-message");
  await expect(refused).toContainText("4711-geheim");
  await expect(refused.getByRole("alert")).toContainText("Die Owner erlauben in diesem Space keine");
  await expect(messageAt(bensPage, 1)).toHaveCount(0);

  // Allowed again, the same message goes out as what it was, with every character of it.
  await allowSelfDeleting(page, main.spaceId);
  await refused.getByTestId("outgoing-retry").click();
  await expect(refused).toHaveCount(0);
  const message = messageAt(bensPage, 1);
  await message.getByTestId("self-deleting-open").click();
  await expect(message.getByTestId("message-body")).toHaveText("//intern: 4711-geheim");
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(messageAt(page, 1)).toBeVisible();
  await expect(notice).toHaveCount(0);

  // Whoever looks at another conversation in between finds the text covered again.
  await createChannel(bensPage, space, "planung");
  await openConversation(bensPage, "planung");
  await expect(message).toHaveCount(0);
  await openConversation(bensPage, main.name);
  await expect(message.getByTestId("self-deleting")).toHaveAttribute("data-state", "opened");
  await expect(message.getByTestId("message-body")).toHaveCount(0);
});

test("whoever it mentions sees that at once, without the message saying it, and bots alone get none", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await allowSelfDeleting(page, main.spaceId);
  const bensId = await ownMemberId(bensPage, space);
  const link = conversationLink(bensPage, main.name);
  await openView(bensPage, "members");
  await postCovered(page, main, "Der Code ist 1234", 600);
  await expect(link).toHaveAttribute("data-mentions", "0");
  await postCovered(page, main, `<@${bensId}> Der Code ist 5678`, 600);
  await expect(link).toHaveAttribute("data-mentions", "1");
  await link.click();
  await expect(messageAt(bensPage, 2).getByTestId("self-deleting")).toHaveAttribute("data-state", "covered");
  await expect(link).toHaveAttribute("data-mentions", "0");

  // In a direct message with a bot there is nobody who could open one.
  const bots = `/api/v1/spaces/${main.spaceId}/bots`;
  const bot = await call<{ id: string }>(page, "POST", bots, { name: "Helfer" });
  await expect(button(page)).toBeVisible();
  await openDirect(page, space, [bot.id]);
  await openConversation(page, "Helfer");
  await expect(page.getByTestId("composer-attach")).toBeVisible();
  await expect(button(page)).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the composer and the message are accessible, also in a narrow window (${colorScheme})`, async ({
    page,
    newSession,
  }) => {
    const { bensPage, main } = await spaceWithTwo(page, newSession);
    await allowSelfDeleting(page, main.spaceId);
    for (const shown of [page, bensPage]) {
      await shown.emulateMedia({ colorScheme });
    }
    const input = page.getByTestId("composer-input");
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 740 });
      await input.focus();
      await chooseTime(page, 600);
      await expectAccessible(page, "[data-testid='composer']");
      // Nothing is wider than the window, and Send stays in the row of the buttons.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const [attachBox, sendBox] = await Promise.all(
        ["composer-attach", "composer-send"].map((id) => page.getByTestId(id).boundingBox()),
      );
      expect(sendBox?.y).toBe(attachBox?.y);
      await button(page).click();
      await expectAccessible(page, "[data-testid='composer-self-deleting-content']");
      await page.getByTestId("self-deleting-off").click();
      await expect(input).toBeFocused();
      await expect(page.getByTestId("composer-self-deleting-notice")).toHaveCount(0);
    }
    await sendCovered(page, "Der Code ist 1234, und danach kommt noch ein längerer Text, der umbricht.");
    await expectAccessible(page, "[data-testid='self-deleting']");

    await bensPage.setViewportSize({ width: 360, height: 740 });
    const box = messageAt(bensPage, 1).getByTestId("self-deleting");
    await expect(box).toHaveAttribute("data-state", "covered");
    await expectAccessible(bensPage, "[data-testid='self-deleting']");
    await box.getByTestId("self-deleting-open").click();
    await expect(box).toHaveAttribute("data-state", "open");
    await expectAccessible(bensPage, "[data-testid='self-deleting']");
    expect(await bensPage.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
}
