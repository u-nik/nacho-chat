import {
  apiError,
  cancelAlert,
  confirmAlert,
  controlEvents,
  createSpace,
  expectShell,
  openView,
  signUp,
} from "./support/app.ts";
import {
  archiveChannel,
  bodyAt,
  createChannel,
  expectConversation,
  history,
  mainChannel,
  messageAt,
  openConversation,
  openMessageMenu,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import {
  attach,
  card,
  eicarFile,
  expectImageLoaded,
  FILES_ORIGIN,
  pending,
  pngFile,
  textFile,
} from "./support/files.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// Where the browser announces a file to the server before uploading it.
const ANNOUNCE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/files$/;
const FILE_PATH = /^\/api\/v1\/spaces\/[^/]+\/files\/[^/]+$/;

test("a file goes out with the message, is cleared and can be fetched by the others", { tag: "@stores" }, async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const notes = textFile("Notizen.txt", "Besprechung am Montag\n");
  const photo = pngFile("Skizze.png", 640, 400);

  await page.getByTestId("composer-attach").focus();
  await attach(page, [notes, photo]);
  await expect(page.getByTestId("pending-attachments")).toBeVisible();
  await expect(pending(page, notes.name)).toHaveAttribute("data-status", "ready");
  await expect(pending(page, photo.name)).toHaveAttribute("data-status", "ready");

  const sent = await sendMessage(page, "Hier die Unterlagen");
  await expect(page.getByTestId("pending-attachment")).toHaveCount(0);
  await expect(sent.getByTestId("message-body")).toHaveText("Hier die Unterlagen");

  // Ben sees the same message: the file is cleared, the image has its thumbnail.
  const received = messageAt(bensPage, 1);
  await expect(received.getByTestId("message-body")).toHaveText("Hier die Unterlagen");
  const file = card(received, notes.name);
  await expect(file).toHaveAttribute("data-status", "released");
  const image = received.getByTestId("attachment-image");
  await expect(image).toBeVisible();
  await expectImageLoaded(image);
  await expect(image.locator("img")).toHaveAttribute("alt", photo.name);
  // For Anna, who sent it, the display changes without reloading too.
  await expect(card(sent, notes.name)).toHaveAttribute("data-status", "released");
  await expectImageLoaded(sent.getByTestId("attachment-image"));

  // The address on the card leads through the API into the object storage, which serves the file as a download.
  const href = await file.getByTestId("attachment-download").getAttribute("href");
  expect(href).toMatch(/^\/api\/v1\/spaces\/[^/]+\/files\/[^/]+\/content\?download=true$/);
  const download = await bensPage.request.get(href ?? "");
  expect(download.ok()).toBe(true);
  expect(new URL(download.url()).origin).toBe(FILES_ORIGIN);
  expect(await download.text()).toBe("Besprechung am Montag\n");
  expect(download.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(download.headers()["content-type"]).toBe("application/octet-stream");

  // The browser shows the image itself in place: as what the server detected in it.
  const original = await bensPage.request.get((await image.getAttribute("href")) ?? "");
  expect(original.ok()).toBe(true);
  expect(original.headers()["content-type"]).toBe("image/png");
  expect(original.headers()["content-disposition"]).toMatch(/^inline;/);
  expect((await original.body()).equals(photo.buffer)).toBe(true);

  // Without a session, the address leads nowhere.
  const anonymous = await bensPage.context().browser()?.newContext();
  const refused = await anonymous?.request.get(new URL(href ?? "", bensPage.url()).toString(), { maxRedirects: 0 });
  expect(refused?.status()).toBe(401);
  await anonymous?.close();
});

test("an image that nothing has scanned says so where the installation shows it all the same", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  const photo = pngFile("Skizze.png", 320, 200);
  await attach(page, [photo]);
  await expect(pending(page, photo.name)).toHaveAttribute("data-status", "ready");
  const sent = await sendMessage(page, "Ohne Prüfung");
  const image = sent.getByTestId("attachment-image");
  await expectImageLoaded(image);
  await expect(image).toHaveAttribute("data-unscanned", "false");
  await expect(sent.getByTestId("image-notice")).toHaveCount(0);

  // As an installation answers that has no virus scanner and has thumbnails made of such images too.
  await page.route(/\/conversations\/[^/]+\/messages\?/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({
      response: answer,
      body: (await answer.text()).replaceAll('"unscanned":false', '"unscanned":true'),
    });
  });
  await page.reload();
  await expectImageLoaded(image);
  await expect(image).toHaveAttribute("data-unscanned", "true");
  await expect(sent.getByTestId("image-notice")).toHaveText("Nicht geprüft");
  // The image opens and its menu works as on any other.
  await expect(image).toHaveAttribute("href", /\/content$/);
  await image.hover();
  await sent.getByTestId("attachment-menu").click();
  await expect(page.getByTestId("attachment-remove")).toBeVisible();
});

test("what the virus scan finds does not go out, and only whoever uploaded it learns why", { tag: "@stores" }, async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const virus = eicarFile("rechnung.com");
  const notes = textFile("Notizen.txt", "Besprechung am Montag\n");
  // A second tab of the same person: the file is not attached to the composer there; the tab loads its name.
  const otherTab = await page.context().newPage();
  await otherTab.goto(page.url());
  await expectConversation(otherTab, main.name);

  await attach(page, [virus, notes]);
  await page.getByTestId("composer-input").fill("Die Rechnung");
  // The scan is faster than the person: at the composer the file shows as blocked, and a notice says why.
  const blocked = pending(page, virus.name);
  await expect(blocked).toHaveAttribute("data-status", "blocked");
  await expect(blocked.getByTestId("pending-attachment-blocked")).toBeVisible();
  await expect(blocked.getByTestId("pending-attachment-retry")).toHaveCount(0);
  const notice = page.getByTestId("toast-file-blocked");
  await expect(notice).toContainText(virus.name);
  await expect(notice).toContainText("Schadsoftware");
  await expect(otherTab.getByTestId("toast-file-blocked")).toContainText(virus.name);
  await expect(pending(page, notes.name)).toHaveAttribute("data-status", "ready");
  // With it nothing goes out; without it, it does.
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await blocked.getByTestId("pending-attachment-remove").click();
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  const sent = await sendMessage(page, "Die Rechnung");
  await expect(sent.getByTestId("attachment-card")).toHaveCount(1);
  // The scan checked the other file and cleared it.
  await expect(card(sent, notes.name)).toHaveAttribute("data-status", "released");
  await expect(card(sent, notes.name)).toHaveAttribute("data-unscanned", "false");

  // Ben gets only the checked file and no notice: the reason concerns only the person who uploaded it.
  const received = messageAt(bensPage, 1);
  await expect(card(received, notes.name)).toHaveAttribute("data-status", "released");
  await expect(received.getByTestId("attachment-card")).toHaveCount(1);
  await expect(bensPage.getByTestId("toast-file-blocked")).toHaveCount(0);
});

test("if a file is blocked while the connection is down, the composer learns of it on reconnecting", async ({
  page,
  newSession,
}) => {
  const { main } = await spaceWithTwo(page, newSession);
  const line = await controlEvents(page);
  await page.reload();
  await expectConversation(page, main.name);
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  await line.cut();
  await expect(page.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");

  // The scan blocks the file while the page hears nothing: at the composer it still counts as ready.
  const virus = eicarFile("rechnung.com");
  await attach(page, [virus]);
  const blocked = pending(page, virus.name);
  await expect(blocked).toHaveAttribute("data-status", "ready");
  const fileId = await blocked.getAttribute("data-file-id");
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/spaces/${main.spaceId}/files/${fileId}`);
      return ((await response.json()) as { status: string }).status;
    })
    .toBe("blocked");
  await expect(blocked).toHaveAttribute("data-status", "ready");

  // Once the connection is back, the file asks for its state: blocked, with the notice saying why.
  line.restore();
  await expect(blocked).toHaveAttribute("data-status", "blocked");
  await expect(page.getByTestId("toast-file-blocked")).toContainText(virus.name);
  await page.getByTestId("composer-input").fill("Die Rechnung");
  await expect(page.getByTestId("composer-send")).toBeDisabled();
});

test("a message works with a file and no text, and what was removed stays out", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const kept = textFile("bleibt.txt", "eins");
  const dropped = textFile("geht.txt", "zwei");

  // Without text and without a file, there is nothing to send.
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await attach(page, [kept, dropped, textFile("leer.txt", "")]);
  // The field does not accept an empty file and says why.
  await expect(page.getByTestId("refused-files")).toContainText("leer.txt");
  await expect(page.getByTestId("pending-attachment")).toHaveCount(2);
  await page.getByTestId("refused-files-dismiss").click();
  await expect(page.getByTestId("refused-files")).toHaveCount(0);

  await expect(pending(page, dropped.name)).toHaveAttribute("data-status", "ready");
  await pending(page, dropped.name).getByTestId("pending-attachment-remove").click();
  await expect(pending(page, kept.name)).toHaveAttribute("data-status", "ready");
  await expect(page.getByTestId("pending-attachment")).toHaveCount(1);

  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await page.getByTestId("composer-send").click();
  const sent = messageAt(page, 1);
  await expect(card(sent, kept.name)).toHaveAttribute("data-status", "released");
  await expect(sent.getByTestId("attachment-card")).toHaveCount(1);
  await expect(sent.getByTestId("message-body")).toHaveCount(0);
  await expect(page.getByTestId("pending-attachment")).toHaveCount(0);
  await expect(page.getByTestId("composer-send")).toBeDisabled();

  const received = messageAt(bensPage, 1);
  await expect(card(received, kept.name)).toHaveAttribute("data-status", "released");
  await expect(received.getByTestId("attachment-card")).toHaveCount(1);
});

test("a file comes off a sent message, and the other person sees it go without reloading", { tag: "@stores" }, async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const wrong = textFile("falsch.txt", "nicht für alle\n");
  const right = textFile("richtig.txt", "für alle\n");
  const photo = pngFile("Foto.png", 320, 200);
  await attach(page, [wrong, right, photo]);
  for (const file of [wrong, right, photo]) {
    await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  }
  const sent = await sendMessage(page, "Die Unterlagen");
  const received = messageAt(bensPage, 1);
  await expect(card(received, wrong.name)).toHaveAttribute("data-status", "released");
  await expect(card(received, right.name)).toHaveAttribute("data-status", "released");
  await expectImageLoaded(received.getByTestId("attachment-image"));
  await expectImageLoaded(sent.getByTestId("attachment-image"));

  // Ben is a member: Anna's files have no menu for him.
  await expect(received.getByTestId("attachment-menu")).toHaveCount(0);

  // Anna takes one file off through its menu, after a confirmation. Focus goes on to the next file.
  await card(sent, wrong.name).getByTestId("attachment-menu").click();
  await page.getByTestId("attachment-remove").click();
  await confirmAlert(page);
  await expect(card(sent, wrong.name)).toHaveCount(0);
  await expect(card(sent, right.name).getByTestId("attachment-menu")).toBeFocused();
  // Ben sees it go without reloading; the text and the other files stay, and nothing counts as edited.
  await expect(card(received, wrong.name)).toHaveCount(0);
  await expect(card(received, right.name)).toBeVisible();
  await expect(received.getByTestId("attachment-image")).toBeVisible();
  await expect(bodyAt(bensPage, 1)).toHaveText("Die Unterlagen");
  await expect(received).toHaveAttribute("data-edited", "false");

  // The image has its menu over it, shown while the pointer is on the image.
  await sent.getByTestId("attachment-image").hover();
  await sent
    .getByTestId("message-attachments")
    .getByRole("listitem")
    .filter({ has: page.getByTestId("attachment-image") })
    .getByTestId("attachment-menu")
    .click();
  await page.getByTestId("attachment-remove").click();
  await confirmAlert(page);
  await expect(sent.getByTestId("attachment-image")).toHaveCount(0);
  await expect(received.getByTestId("attachment-image")).toHaveCount(0);

  // The editing field lists the files with the same action. The message has text: its last file can go as well.
  await openMessageMenu(page, sent);
  await page.getByTestId("message-edit").click();
  const listed = page.getByTestId("message-editor-file");
  await expect(listed).toHaveCount(1);
  await expect(listed).toContainText(right.name);
  await listed.getByTestId("message-editor-file-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("message-editor-file")).toHaveCount(0);
  // Without a file, the text can no longer be emptied.
  await page.getByTestId("message-editor-input").fill("");
  await expect(page.getByTestId("message-editor-save")).toBeDisabled();
  await page.getByTestId("message-editor-input").press("Escape");
  await expect(page.getByTestId("message-editor")).toHaveCount(0);
  await expect(sent.getByTestId("message-attachments")).toHaveCount(0);
  await expect(received.getByTestId("message-attachments")).toHaveCount(0);
  await expect(bodyAt(bensPage, 1)).toHaveText("Die Unterlagen");

  // As the owner, Anna may also take Ben's files off his messages.
  await attach(bensPage, [textFile("von-ben.txt", "Ben\n")]);
  await expect(pending(bensPage, "von-ben.txt")).toHaveAttribute("data-status", "ready");
  await sendMessage(bensPage, "Von Ben");
  const bens = messageAt(page, 2);
  await expect(card(bens, "von-ben.txt")).toHaveAttribute("data-status", "released");
  await card(bens, "von-ben.txt").getByTestId("attachment-menu").click();
  await page.getByTestId("attachment-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("von-ben.txt");
  await confirmAlert(page);
  await expect(card(messageAt(bensPage, 2), "von-ben.txt")).toHaveCount(0);
  await expect(bodyAt(bensPage, 2)).toHaveText("Von Ben");
});

test("the only file of a message without text stays; the prompt offers to delete the message instead", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const only = textFile("einzig.txt", "alles\n");
  await attach(page, [only]);
  await expect(pending(page, only.name)).toHaveAttribute("data-status", "ready");
  await page.getByTestId("composer-send").click();
  const sent = messageAt(page, 1);
  await expect(card(sent, only.name)).toHaveAttribute("data-status", "released");
  await expect(card(messageAt(bensPage, 1), only.name)).toBeVisible();

  // Declined: everything stays.
  await card(sent, only.name).getByTestId("attachment-menu").click();
  await page.getByTestId("attachment-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(only.name);
  await cancelAlert(page);
  await expect(card(sent, only.name)).toBeVisible();

  // Confirmed: the message goes, for both.
  await card(sent, only.name).getByTestId("attachment-menu").click();
  await page.getByTestId("attachment-remove").click();
  await confirmAlert(page);
  for (const view of [page, bensPage]) {
    await expect(messageAt(view, 1)).toHaveAttribute("data-deleted", "true");
    await expect(messageAt(view, 1).getByTestId("attachment-card")).toHaveCount(0);
  }
});

test("if the server finds the message without text after all, the same offer to delete it follows", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const file = textFile("rest.txt", "rest\n");
  await attach(page, [file]);
  await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  await page.getByTestId("composer-input").fill("Noch mit Text");
  await page.getByTestId("composer-send").click();
  const sent = messageAt(page, 1);
  await expect(card(sent, file.name)).toHaveAttribute("data-status", "released");

  // Another tab has emptied the text in the meantime: the client still sees it, the server refuses. The answer waits
  // until the first prompt is closed, so the second one is not mistaken for it.
  guard.allowStatus(409, FILE_PATH);
  let refuse: () => void = () => {};
  const refused = new Promise<void>((resolve) => {
    refuse = resolve;
  });
  await page.route(
    (url) => FILE_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "DELETE") {
        await route.continue();
        return;
      }
      await refused;
      await route.fulfill(apiError(409, "message_would_be_empty"));
    },
  );
  await card(sent, file.name).getByTestId("attachment-menu").click();
  await page.getByTestId("attachment-remove").click();
  await confirmAlert(page);
  refuse();
  await expect(page.getByTestId("alert-dialog")).toContainText("Nachricht löschen");
  await expect(page.getByTestId("alert-dialog")).toContainText(file.name);
  await cancelAlert(page);
  await expect(card(sent, file.name)).toBeVisible();
  await expect(sent).not.toHaveAttribute("data-deleted", "true");
});

test("sending waits until every file is uploaded", async ({ page, newSession }) => {
  await spaceWithTwo(page, newSession);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`${FILES_ORIGIN}/**`, async (route) => {
    if (route.request().method() === "PUT") {
      await held;
    }
    await route.continue();
  });

  const file = textFile("langsam.txt", "kommt gleich");
  await attach(page, [file]);
  await expect(pending(page, file.name)).toHaveAttribute("data-status", "uploading");
  await expect(pending(page, file.name).getByRole("progressbar")).toBeVisible();
  await page.getByTestId("composer-input").fill("Mit Anhang");
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  // Enter does not send anything now either: the text stays.
  await page.getByTestId("composer-input").press("Enter");
  await expectField(page.getByTestId("composer-input")).toHaveValue("Mit Anhang");
  await expect(history(page)).toHaveAttribute("data-last-seq", "0");

  release();
  await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await page.getByTestId("composer-input").press("Enter");
  const sent = messageAt(page, 1);
  await expect(sent.getByTestId("message-body")).toHaveText("Mit Anhang");
  await expect(card(sent, file.name)).toHaveAttribute("data-status", "released");
});

test("a failed upload stays with its reason and can be retried", async ({
  page,
  newSession,
  guard,
}) => {
  await spaceWithTwo(page, newSession);
  // The browser reports the aborted request in the console.
  guard.allowConsole(/net::ERR_FAILED/);
  let failures = 1;
  await page.route(`${FILES_ORIGIN}/**`, async (route) => {
    if (route.request().method() === "PUT" && failures > 0) {
      failures -= 1;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  const file = textFile("zweiter-anlauf.txt", "doch noch");
  await attach(page, [file]);
  const entry = pending(page, file.name);
  await expect(entry).toHaveAttribute("data-status", "failed");
  await expect(entry.getByRole("alert")).toHaveAttribute("data-code", "network");
  // A failed file holds the message back.
  await page.getByTestId("composer-input").fill("Anlauf");
  await expect(page.getByTestId("composer-send")).toBeDisabled();

  await entry.getByTestId("pending-attachment-retry").click();
  await expect(entry).toHaveAttribute("data-status", "ready");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await page.getByTestId("composer-send").click();
  await expect(card(messageAt(page, 1), file.name)).toHaveAttribute("data-status", "released");
});

test("if a file fails at the server, the reference of its response shows next to it", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  guard.allowStatus(500, ANNOUNCE_PATH);
  await page.route(
    (url) => ANNOUNCE_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(500, "internal")),
  );

  const file = textFile("abgelehnt.txt", "kommt nicht an");
  await attach(page, [file]);
  const entry = pending(page, file.name);
  await expect(entry).toHaveAttribute("data-status", "failed");
  await expect(entry.getByRole("alert")).toHaveAttribute("data-code", "internal");
  await expect(entry.getByTestId("pending-attachment-reference")).toContainText("e2e-internal");
});

test("once the limit of files per hour is reached, the draft names it, and a later attempt goes through", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  // The server answers as if the person had already announced 200 files in the last hour.
  guard.allowStatus(429, ANNOUNCE_PATH);
  let limited = true;
  await page.route(
    (url) => ANNOUNCE_PATH.test(url.pathname),
    async (route) => {
      if (limited) {
        await route.fulfill(apiError(429, "rate_limited"));
        return;
      }
      await route.fallback();
    },
  );

  const file = textFile("eine-zu-viel.txt", "kommt später");
  await attach(page, [file]);
  const entry = pending(page, file.name);
  await expect(entry).toHaveAttribute("data-status", "failed");
  const alert = entry.getByRole("alert");
  await expect(alert).toHaveAttribute("data-code", "rate_limited");
  await expect(alert).toContainText("200 Dateien");
  await expect(alert).toContainText("letzten Stunde");

  // Unlike with full storage, waiting helps.
  limited = false;
  await entry.getByTestId("pending-attachment-retry").click();
  await expect(entry).toHaveAttribute("data-status", "ready");
});

test("if deleted files still fill the storage of the Space, the draft says when room comes back", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  // The server answers as if the Space already occupied all it may, deleted files included.
  guard.allowStatus(429, ANNOUNCE_PATH);
  await page.route(
    (url) => ANNOUNCE_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(429, "storage_occupied")),
  );

  const file = textFile("kein-platz.txt", "kommt nicht an");
  await attach(page, [file]);
  const alert = pending(page, file.name).getByRole("alert");
  await expect(alert).toHaveAttribute("data-code", "storage_occupied");
  await expect(alert).toContainText("Gelöschte Dateien");
  await expect(alert).toContainText("30 Tage");
});

test("the settings show what the Space's files take up, and what stays after a deletion until when", {
  tag: "@stores",
}, async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const kept = textFile("bleibt.txt", "x".repeat(3000));
  const removed = textFile("geht.txt", "x".repeat(2000));
  await attach(page, [kept, removed]);
  await expect(pending(page, kept.name)).toHaveAttribute("data-status", "ready");
  await expect(pending(page, removed.name)).toHaveAttribute("data-status", "ready");

  const used = page.getByTestId("space-storage-used");
  const deleted = page.getByTestId("space-storage-kept");
  const occupied = page.getByTestId("space-storage-occupied");
  await openView(page, "settings");
  await expect(used).toHaveAttribute("data-bytes", "5000");
  await expect(used).toContainText("5 GB");
  await expect(deleted).toHaveAttribute("data-bytes", "0");
  await expect(occupied).toHaveAttribute("data-bytes", "5000");
  await expect(occupied).toContainText("10 GB");
  await expect(page.getByTestId("space-storage-removal")).toHaveCount(0);

  await openConversation(page, main.name);
  await Promise.all([
    page.waitForResponse((response) => response.request().method() === "DELETE" && response.status() === 204),
    pending(page, removed.name).getByTestId("pending-attachment-remove").click(),
  ]);
  await openView(page, "settings");
  // The numbers were just loaded; a new page asks for them again.
  await page.reload();
  await expect(used).toHaveAttribute("data-bytes", "3000");
  await expect(deleted).toHaveAttribute("data-bytes", "2000");
  await expect(occupied).toHaveAttribute("data-bytes", "5000");
  const due = await page.evaluate(() =>
    new Intl.DateTimeFormat("de-DE", { dateStyle: "long" }).format(Date.now() + 30 * 24 * 60 * 60 * 1000),
  );
  await expect(page.getByTestId("space-storage-removal")).toContainText(due);
});

test("files can also be added by dropping them on the field and by pasting from the clipboard", async ({
  page,
  newSession,
}) => {
  await spaceWithTwo(page, newSession);

  const dropped = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["abgelegt"], "abgelegt.txt", { type: "text/plain" }));
    return transfer;
  });
  await page.getByTestId("composer").dispatchEvent("dragover", { dataTransfer: dropped });
  await expect(page.getByTestId("composer")).toHaveAttribute("data-dragging", "true");
  await expect(page.getByTestId("composer-drop-hint")).toBeVisible();
  await page.getByTestId("composer").dispatchEvent("drop", { dataTransfer: dropped });
  await expect(page.getByTestId("composer")).toHaveAttribute("data-dragging", "false");
  await expect(pending(page, "abgelegt.txt")).toHaveAttribute("data-status", "ready");

  // Dropping a file beside the field does not open it in place of the application.
  const beside = await history(page).evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["daneben"], "daneben.txt", { type: "text/plain" }));
    const event = new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(beside).toBe(true);
  await expect(page.getByTestId("pending-attachment")).toHaveCount(1);

  await page.getByTestId("composer-input").focus();
  await page.getByTestId("composer-input").evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["eingefügt"], "eingefügt.txt", { type: "text/plain" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await expect(pending(page, "eingefügt.txt")).toHaveAttribute("data-status", "ready");
  // The file was pasted, not its name as text.
  await expectField(page.getByTestId("composer-input")).toHaveValue("");

  await page.getByTestId("composer-send").click();
  const sent = messageAt(page, 1);
  await expect(card(sent, "abgelegt.txt")).toHaveAttribute("data-status", "released");
  await expect(card(sent, "eingefügt.txt")).toHaveAttribute("data-status", "released");
});

test("a file at a channel that has since been archived does not hold back the reload to a new build", async ({
  page,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const channel = await createChannel(page, space, `ablage-${unique()}`);
  // With the test's clock, the build query and the repeated check run on demand.
  await page.clock.install();
  await page.reload();
  await expectShell(page, person);
  await openConversation(page, channel.name);
  const file = textFile("liegen-geblieben.txt", "nie gesendet");
  await attach(page, [file]);
  await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  await page.getByTestId("composer-input").blur();
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });

  // The server reports a newer build. The file at the composer would be gone after the reload: the page waits.
  await page.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = page.waitForResponse("**/api/version");
  await page.clock.fastForward("05:00");
  await answered;
  await page.clock.fastForward("01:00");
  await expect(pending(page, file.name)).toBeVisible();
  expect(loads).toBe(0);

  // Once archived, the channel has no composer anymore; nobody misses the file there, and the next check reloads.
  await archiveChannel(page, channel);
  await expect(page.getByTestId("archived-notice")).toBeVisible();
  const reloaded = page.waitForEvent("load");
  await page.clock.fastForward("01:00");
  await reloaded;
  await expectShell(page, person);
});
