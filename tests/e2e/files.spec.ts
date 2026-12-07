import { apiError, controlEvents, createSpace, expectShell, signUp } from "./support/app.ts";
import {
  archiveChannel,
  createChannel,
  expectConversation,
  history,
  mainChannel,
  messageAt,
  openConversation,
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
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";
import { unique } from "./support/unique.ts";

// Wo der Browser eine Datei beim Server anmeldet, bevor er sie hochlädt.
const ANNOUNCE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/files$/;

test("eine Datei geht mit der Nachricht hinaus, wird freigegeben und lässt sich von den anderen abrufen", async ({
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

  // Bei Ben steht dieselbe Nachricht: Die Datei ist freigegeben, das Bild hat sein Vorschaubild.
  const received = messageAt(bensPage, 1);
  await expect(received.getByTestId("message-body")).toHaveText("Hier die Unterlagen");
  const file = card(received, notes.name);
  await expect(file).toHaveAttribute("data-status", "released");
  const image = received.getByTestId("attachment-image");
  await expect(image).toBeVisible();
  await expectImageLoaded(image);
  await expect(image.locator("img")).toHaveAttribute("alt", photo.name);
  // Auch bei Anna, die gesendet hat, wechselt die Anzeige ohne Neuladen.
  await expect(card(sent, notes.name)).toHaveAttribute("data-status", "released");
  await expectImageLoaded(sent.getByTestId("attachment-image"));

  // Die Adresse an der Karte führt über die API in den Objektspeicher; der liefert die Datei als Download aus.
  const href = await file.getByTestId("attachment-download").getAttribute("href");
  expect(href).toMatch(/^\/api\/v1\/spaces\/[^/]+\/files\/[^/]+\/content$/);
  const download = await bensPage.request.get(href ?? "");
  expect(download.ok()).toBe(true);
  expect(new URL(download.url()).origin).toBe(FILES_ORIGIN);
  expect(await download.text()).toBe("Besprechung am Montag\n");
  expect(download.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(download.headers()["content-type"]).toBe("application/octet-stream");

  // Das Bild selbst zeigt der Browser an Ort und Stelle: als das, was der Server darin erkannt hat.
  const original = await bensPage.request.get((await image.getAttribute("href")) ?? "");
  expect(original.ok()).toBe(true);
  expect(original.headers()["content-type"]).toBe("image/png");
  expect(original.headers()["content-disposition"]).toMatch(/^inline;/);
  expect((await original.body()).equals(photo.buffer)).toBe(true);

  // Ohne Session führt die Adresse nirgends hin.
  const anonymous = await bensPage.context().browser()?.newContext();
  const refused = await anonymous?.request.get(new URL(href ?? "", bensPage.url()).toString(), { maxRedirects: 0 });
  expect(refused?.status()).toBe(401);
  await anonymous?.close();
});

test("was der Virenscan findet, geht nicht hinaus, und nur wer es hochgeladen hat, erfährt warum", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const virus = eicarFile("rechnung.com");
  const notes = textFile("Notizen.txt", "Besprechung am Montag\n");
  // Ein zweiter Tab derselben Person: Die Datei hängt dort nicht am Eingabefeld, ihren Namen lädt er.
  const otherTab = await page.context().newPage();
  await otherTab.goto(page.url());
  await expectConversation(otherTab, main.name);

  await attach(page, [virus, notes]);
  await page.getByTestId("composer-input").fill("Die Rechnung");
  // Der Scan ist schneller als die Person: Am Eingabefeld steht die Datei als blockiert, und ein Hinweis sagt, warum.
  const blocked = pending(page, virus.name);
  await expect(blocked).toHaveAttribute("data-status", "blocked");
  await expect(blocked.getByTestId("pending-attachment-blocked")).toBeVisible();
  await expect(blocked.getByTestId("pending-attachment-retry")).toHaveCount(0);
  const notice = page.getByTestId("toast-file-blocked");
  await expect(notice).toContainText(virus.name);
  await expect(notice).toContainText("Schadsoftware");
  await expect(otherTab.getByTestId("toast-file-blocked")).toContainText(virus.name);
  await expect(pending(page, notes.name)).toHaveAttribute("data-status", "ready");
  // Mit ihr geht nichts hinaus, ohne sie schon.
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await blocked.getByTestId("pending-attachment-remove").click();
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  const sent = await sendMessage(page, "Die Rechnung");
  await expect(sent.getByTestId("attachment-card")).toHaveCount(1);
  // Die andere Datei hat der Scan geprüft und freigegeben.
  await expect(card(sent, notes.name)).toHaveAttribute("data-status", "released");
  await expect(card(sent, notes.name)).toHaveAttribute("data-unscanned", "false");

  // Ben bekommt nur die geprüfte Datei und keinen Hinweis: Der Grund geht nur die Person an, die hochgeladen hat.
  const received = messageAt(bensPage, 1);
  await expect(card(received, notes.name)).toHaveAttribute("data-status", "released");
  await expect(received.getByTestId("attachment-card")).toHaveCount(1);
  await expect(bensPage.getByTestId("toast-file-blocked")).toHaveCount(0);
});

test("fällt die Sperre einer Datei in einen Abriss der Verbindung, erfährt das Eingabefeld sie beim Neuverbinden", async ({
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

  // Der Scan blockiert die Datei, während die Seite nichts hört: Am Eingabefeld gilt sie weiter als bereit.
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

  // Steht die Verbindung wieder, fragt die Datei ihren Stand nach: blockiert, mit dem Hinweis, warum.
  line.restore();
  await expect(blocked).toHaveAttribute("data-status", "blocked");
  await expect(page.getByTestId("toast-file-blocked")).toContainText(virus.name);
  await page.getByTestId("composer-input").fill("Die Rechnung");
  await expect(page.getByTestId("composer-send")).toBeDisabled();
});

test("eine Nachricht kommt mit einer Datei ohne Text aus, und was entfernt wurde, bleibt da", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const kept = textFile("bleibt.txt", "eins");
  const dropped = textFile("geht.txt", "zwei");

  // Ohne Text und ohne Datei gibt es nichts zu senden.
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await attach(page, [kept, dropped, textFile("leer.txt", "")]);
  // Eine leere Datei nimmt das Feld nicht an und sagt, warum.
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

test("Senden wartet, bis jede Datei hochgeladen ist", async ({ page, newSession }) => {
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
  // Auch Enter sendet jetzt nichts: Der Text bleibt stehen.
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("composer-input")).toHaveValue("Mit Anhang");
  await expect(history(page)).toHaveAttribute("data-last-seq", "0");

  release();
  await expect(pending(page, file.name)).toHaveAttribute("data-status", "ready");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await page.getByTestId("composer-input").press("Enter");
  const sent = messageAt(page, 1);
  await expect(sent.getByTestId("message-body")).toHaveText("Mit Anhang");
  await expect(card(sent, file.name)).toHaveAttribute("data-status", "released");
});

test("ein gescheiterter Upload bleibt mit seinem Grund stehen und lässt sich wiederholen", async ({
  page,
  newSession,
  guard,
}) => {
  await spaceWithTwo(page, newSession);
  // Der Browser meldet den abgebrochenen Aufruf in der Konsole.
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
  // Eine gescheiterte Datei hält die Nachricht auf.
  await page.getByTestId("composer-input").fill("Anlauf");
  await expect(page.getByTestId("composer-send")).toBeDisabled();

  await entry.getByTestId("pending-attachment-retry").click();
  await expect(entry).toHaveAttribute("data-status", "ready");
  await expect(page.getByTestId("composer-send")).toBeEnabled();
  await page.getByTestId("composer-send").click();
  await expect(card(messageAt(page, 1), file.name)).toHaveAttribute("data-status", "released");
});

test("scheitert eine Datei am Server, steht die Referenz seiner Antwort daneben", async ({ page, guard }) => {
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

test("ist die Grenze der Dateien je Stunde erreicht, nennt der Entwurf sie, und ein späterer Versuch geht durch", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  // Der Server antwortet, als hätte die Person in der letzten Stunde schon 200 Dateien angemeldet.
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

  // Anders als beim vollen Speicher hilft Warten.
  limited = false;
  await entry.getByTestId("pending-attachment-retry").click();
  await expect(entry).toHaveAttribute("data-status", "ready");
});

test("Dateien kommen auch durch Ablegen auf dem Feld und durch Einfügen aus der Zwischenablage dazu", async ({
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

  // Eine Datei neben dem Feld loszulassen, öffnet sie nicht anstelle der Anwendung.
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
  // Eingefügt wurde die Datei, nicht ihr Name als Text.
  await expect(page.getByTestId("composer-input")).toHaveValue("");

  await page.getByTestId("composer-send").click();
  const sent = messageAt(page, 1);
  await expect(card(sent, "abgelegt.txt")).toHaveAttribute("data-status", "released");
  await expect(card(sent, "eingefügt.txt")).toHaveAttribute("data-status", "released");
});

test("eine Datei an einem Channel, der inzwischen archiviert ist, hält das Neuladen auf einen neuen Build nicht auf", async ({
  page,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const channel = await createChannel(page, space, `ablage-${unique()}`);
  // Mit der Uhr des Tests laufen die Abfrage des Builds und die Wiederholung der Prüfung auf Zuruf.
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

  // Der Server meldet einen neueren Build. Die Datei am Eingabefeld wäre nach dem Neuladen weg: Die Seite wartet.
  await page.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = page.waitForResponse("**/api/version");
  await page.clock.fastForward("05:00");
  await answered;
  await page.clock.fastForward("01:00");
  await expect(pending(page, file.name)).toBeVisible();
  expect(loads).toBe(0);

  // Archiviert hat der Channel kein Eingabefeld mehr; die Datei dort vermisst niemand, und die nächste Prüfung lädt neu.
  await archiveChannel(page, channel);
  await expect(page.getByTestId("archived-notice")).toBeVisible();
  const reloaded = page.waitForEvent("load");
  await page.clock.fastForward("01:00");
  await reloaded;
  await expectShell(page, person);
});
