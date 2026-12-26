import type { Page } from "@playwright/test";
import { apiError, confirmAlert } from "./support/app.ts";
import { bodyAt, createChannel, messageAt, openMessageMenu, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { addLink, expectFiles, expectLinks, fileRow } from "./support/conversation.ts";
import {
  attach,
  card,
  expectImageLoaded,
  FILES_ORIGIN,
  pending,
  pngFile,
  textFile,
  type Upload,
} from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, thread } from "./support/interaction.ts";

// All files of a conversation (docs/specification.md 3.33), in the column where a thread and the pinned messages open.

const FILES_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/files$/;

/** Sends files with a message and waits until they are cleared for everybody. */
async function sendFiles(page: Page, text: string, files: Upload[]): Promise<void> {
  await attach(page, files);
  for (const file of files) {
    await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  }
  const message = await sendMessage(page, text);
  for (const file of files.filter((candidate) => candidate.mimeType !== "image/png")) {
    await expect(card(message, file.name)).toHaveAttribute("data-status", "released");
  }
}

test("the files of a conversation stand in one list, which follows what is sent and deleted", {
  tag: "@stores",
}, async ({ page, newSession }) => {
  const { anna, ben, bensPage } = await spaceWithTwo(page, newSession);
  // The keyboard shortcut opens the column, which then has focus.
  await expect(bensPage.getByTestId("conversation-files")).toHaveAttribute("aria-pressed", "false");
  await bensPage.keyboard.press("ControlOrMeta+Shift+E");
  const column = bensPage.getByTestId("files");
  await expect(column).toBeFocused();
  await expect(column.getByTestId("files-empty")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-files")).toHaveAttribute("aria-pressed", "true");

  // What Anna sends shows in Ben's list without reloading, the newest message first.
  await sendFiles(page, "Hier die Unterlagen", [textFile("Notizen.txt", "Montag\n"), pngFile("Skizze.png", 640, 400)]);
  await expectFiles(bensPage, ["Notizen.txt", "Skizze.png"]);
  await sendFiles(bensPage, "Und meine", [textFile("Protokoll.txt", "Dienstag\n")]);
  await expectFiles(bensPage, ["Protokoll.txt", "Notizen.txt", "Skizze.png"]);

  // An image has its thumbnail, every file its size, who sent it and when.
  await expectImageLoaded(fileRow(bensPage, "Skizze.png"));
  await expect(fileRow(bensPage, "Skizze.png").getByTestId("file-author")).toHaveText(anna.name);
  await expect(fileRow(bensPage, "Protokoll.txt").getByTestId("file-author")).toHaveText(ben.name);
  await expect(fileRow(bensPage, "Notizen.txt").getByTestId("file-size")).toContainText("TXT");
  await expect(fileRow(bensPage, "Notizen.txt").locator("time")).toBeVisible();
  // It opens as on its message: through the API into the object storage.
  const link = fileRow(bensPage, "Notizen.txt").getByTestId("file-link");
  await expect(link).toHaveAttribute("target", "_blank");
  const content = await bensPage.request.get((await link.getAttribute("href")) ?? "");
  expect(new URL(content.url()).origin).toBe(FILES_ORIGIN);
  expect(await content.text()).toBe("Montag\n");

  // A file on a reply is one of the conversation's too, and leads to its message.
  await openThread(page, messageAt(page, 1));
  const replies = thread(page);
  await replies.getByTestId("composer-file-input").setInputFiles([textFile("Antwort.txt", "Mittwoch\n")]);
  await expect(replies.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  await replies.getByTestId("composer-send").click();
  await expectFiles(bensPage, ["Antwort.txt", "Protokoll.txt", "Notizen.txt", "Skizze.png"]);

  // "Show message" leads to the reply in its thread, which takes the place of the column.
  await fileRow(bensPage, "Antwort.txt").getByTestId("file-message").click();
  await expect(card(thread(bensPage), "Antwort.txt")).toBeVisible();
  await expect(column).toHaveCount(0);
  await bensPage.getByTestId("conversation-files").click();
  await expectFiles(bensPage, ["Antwort.txt", "Protokoll.txt", "Notizen.txt", "Skizze.png"]);

  // For a message in the history, the column stays open beside it.
  const row = fileRow(bensPage, "Skizze.png");
  const messageId = await row.getAttribute("data-message-id");
  await row.getByTestId("file-message").click();
  await expect(bensPage).toHaveURL(new RegExp(`/m/${messageId}\\?files=true$`));
  await expect(messageAt(bensPage, 1)).toHaveAttribute("data-anchor", "true");
  await expect(column).toBeVisible();

  // With its message, a file leaves the list.
  await openMessageMenu(page, inHistory(page, 1));
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  await expect(bodyAt(bensPage, 1)).toHaveCount(0);
  await expectFiles(bensPage, ["Antwort.txt", "Protokoll.txt"]);

  // Closing from inside the column leads back to the button in the header.
  await column.getByTestId("files-close").click();
  await expect(column).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-files")).toBeFocused();
});

test("the list has pages and shows images, other files or a part of the name", { tag: "@stores" }, async ({
  page,
  newSession,
  guard,
}) => {
  const { space } = await spaceWithTwo(page, newSession);
  await sendFiles(page, "Erstes", [textFile("Bericht 1.txt", "a\n"), pngFile("Foto 1.png", 64, 64)]);
  await sendFiles(page, "Zweites", [textFile("Bericht 2.txt", "b\n"), pngFile("Übersicht.png", 64, 64)]);
  await sendFiles(page, "Drittes", [textFile("Bericht 3.txt", "c\n")]);

  // The server returns the files in pages of 50; the test makes it respond in pages of 2 and fails one of them.
  let failing = true;
  await page.route(
    (url) => FILES_PATH.test(url.pathname),
    async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      if (failing && url.searchParams.has("cursor")) {
        await route.fulfill(apiError(403, "forbidden"));
        return;
      }
      url.searchParams.set("limit", "2");
      await route.continue({ url: url.toString() });
    },
  );
  guard.allowStatus(403, FILES_PATH);
  await page.getByTestId("conversation-files").click();
  const more = page.getByTestId("files-more");
  await expectFiles(page, ["Bericht 3.txt", "Bericht 2.txt"]);
  await more.click();
  await expect(page.getByTestId("files-error")).toHaveAttribute("data-code", "forbidden");
  await expectFiles(page, ["Bericht 3.txt", "Bericht 2.txt"]);
  failing = false;
  await more.click();
  await expectFiles(page, ["Bericht 3.txt", "Bericht 2.txt", "Übersicht.png", "Bericht 1.txt"]);
  await more.click();
  await expectFiles(page, ["Bericht 3.txt", "Bericht 2.txt", "Übersicht.png", "Bericht 1.txt", "Foto 1.png"]);
  await expect(more).toHaveCount(0);

  await page.getByTestId("files-kind-image").click();
  await expect(page.getByTestId("files-kind-image")).toHaveAttribute("aria-pressed", "true");
  await expectFiles(page, ["Übersicht.png", "Foto 1.png"]);
  await page.getByTestId("files-kind-other").click();
  await expectFiles(page, ["Bericht 3.txt", "Bericht 2.txt"]);
  await page.getByTestId("files-kind-all").click();
  // Whatever the case, and an umlaut however it is written.
  await page.getByTestId("files-search").fill("u\u0308bersicht");
  await expectFiles(page, ["Übersicht.png"]);
  // What arrives meanwhile shows only if it matches.
  await sendFiles(page, "Viertes", [textFile("Übersicht als Text.txt", "d\n"), textFile("Bericht 4.txt", "e\n")]);
  await expectFiles(page, ["Übersicht als Text.txt", "Übersicht.png"]);
  await page.getByTestId("files-search").fill("nirgends");
  await expect(page.getByTestId("files-empty")).toBeVisible();
  await expect(page.getByTestId("file-row")).toHaveCount(0);

  // Another conversation starts with its own list, without the search.
  const other = await createChannel(page, space, "anderswo");
  await page.goto(`/s/${space.slug}/c/${other.id}?files=true`);
  await expect(page.getByTestId("files-empty")).toBeVisible();
  await expect(page.getByTestId("files-search")).toHaveValue("");
});

test("what changes before the connection is up, and while the list loads, does not stay as it was", {
  tag: "@stores",
}, async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await addLink(page, main, "Plan");
  await sendFiles(page, "Erstes", [textFile("Alt.txt", "a\n")]);

  // From the reload on, Ben's connection is only established when the test lets it: he hears nothing of what happens.
  let connect = () => {};
  const waiting = new Promise<void>((resolve) => {
    connect = resolve;
  });
  await bensPage.routeWebSocket(/\/ws$/, async (socket) => {
    await waiting;
    socket.connectToServer();
  });
  await bensPage.reload();
  await bensPage.getByTestId("conversation-files").click();
  await expectFiles(bensPage, ["Alt.txt"]);
  await expectLinks(bensPage, ["Plan"]);
  await addLink(page, main, "Wiki");
  await sendFiles(page, "Zweites", [textFile("Neu.txt", "b\n")]);
  await expectFiles(bensPage, ["Alt.txt"]);
  await expectLinks(bensPage, ["Plan"]);
  connect();
  await expectFiles(bensPage, ["Neu.txt", "Alt.txt"]);
  await expectLinks(bensPage, ["Plan", "Wiki"]);

  // The answer to the search was read before the message was deleted, and arrives after it.
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let read = () => {};
  const reading = new Promise<void>((resolve) => {
    read = resolve;
  });
  await bensPage.route(
    (url) => FILES_PATH.test(url.pathname) && url.searchParams.has("query"),
    async (route) => {
      const response = await route.fetch();
      read();
      await held;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await bensPage.getByTestId("files-search").fill(".txt");
  await reading;
  await openMessageMenu(page, inHistory(page, 2));
  await page.getByTestId("message-delete").click();
  await confirmAlert(page);
  await expect(bodyAt(bensPage, 2)).toHaveCount(0);
  answer();
  await expectFiles(bensPage, ["Alt.txt"]);
});

test("whoever does not belong to a channel sees neither its links nor its files", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, "annas-kanal");
  await addLink(page, channel, "Annas Plan");
  await bensPage.goto(`/s/${space.slug}/c/${channel.id}?files=true`);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-files")).toHaveCount(0);
  await expect(bensPage.getByTestId("file-browser")).toHaveCount(0);
  await expect(bensPage.getByTestId("links")).toHaveCount(0);
});
