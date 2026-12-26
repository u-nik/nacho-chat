import { devices, type Locator, type Page } from "@playwright/test";
import { createSpace, openView, signUp } from "./support/app.ts";
import {
  createChannel,
  expectConversation,
  mainChannel,
  messageAt,
  openConversation,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { attachClip, clipPanel, expectPlays, player, positionOf } from "./support/clips.ts";
import { expectField } from "./support/composer.ts";
import { inDesktopApp } from "./support/desktop.ts";
import { usedDevices, watchDevices } from "./support/devices.ts";
import { attach, card, FILES_ORIGIN, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, replyAt, thread } from "./support/interaction.ts";
import { newPerson } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// Clips from the browser's microphone and camera (docs/specification.md 3.7, 3.11). Chromium hands out its fake ones
// without asking.
test.use({
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      // Playing goes on without loudspeakers; one that does not respond would hold up the position.
      "--disable-audio-output",
    ],
  },
});

const CONTENT_PATH = /^\/api\/v1\/spaces\/[^/]+\/files\/[^/]+\/content$/;

/** The person refuses the page the devices, from its next load on, until `allow` is called. */
async function refuseDevices(page: Page): Promise<{ allow: () => Promise<void> }> {
  await page.addInitScript(() => {
    const access = { allowed: false };
    Object.assign(window, { nachoE2eAccess: access });
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!access.allowed) {
        throw new DOMException("Permission denied", "NotAllowedError");
      }
      return original(constraints);
    };
  });
  const allow = () =>
    page.evaluate(() => {
      (window as unknown as { nachoE2eAccess: { allowed: boolean } }).nachoE2eAccess.allowed = true;
    });
  return { allow };
}

/** Counts how often the page has fetched the content of a file. */
function contentReads(page: Page): () => number {
  let reads = 0;
  page.on("request", (request) => {
    if (CONTENT_PATH.test(new URL(request.url()).pathname)) {
      reads += 1;
    }
  });
  return () => reads;
}

/** What can be tapped here is at least as tall as a finger needs it. */
async function expectFingers(scope: Locator): Promise<void> {
  for (const control of await scope.locator("button:visible, input:visible, a:visible").all()) {
    const { height, reach } = await control.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      // A small button reaches beyond itself (`touch-target`).
      reach: Number.parseFloat(getComputedStyle(element, "::after").height) || 0,
    }));
    expect(Math.max(height, reach), await control.evaluate((element) => element.outerHTML)).toBeGreaterThanOrEqual(44);
  }
}

test("a recorded clip is listened to, goes out with a text and plays for another member", { tag: "@stores" }, async ({
  page,
  newSession,
}) => {
  await watchDevices(page);
  const { bensPage } = await spaceWithTwo(page, newSession);
  const input = page.getByTestId("composer-input");
  expect(await usedDevices(page)).toEqual([]);

  // While it is recorded, the time that is left is there to read, and no message goes out without the clip.
  await page.getByTestId("composer-record-audio").click();
  const panel = clipPanel(page);
  await expect(panel).toHaveAttribute("data-phase", "recording");
  expect(await usedDevices(page)).toEqual(["audio"]);
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await expect(panel.getByTestId("clip-left")).toContainText("4:59");
  await input.fill("Hör mal");
  await expect(page.getByTestId("composer-send")).toBeDisabled();
  await input.press("Enter");
  await expectField(input).toHaveValue("Hör mal");
  await panel.getByTestId("clip-stop").click();
  await expect(panel).toHaveAttribute("data-phase", "review");
  // The microphone is off as soon as the recording has ended.
  expect(await usedDevices(page)).toEqual([]);

  // Listened to and discarded: nothing is left of it.
  await panel.getByTestId("media-toggle").click();
  await expectPlays(player(panel));
  await panel.getByTestId("clip-discard").click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("pending-attachment")).toHaveCount(0);

  // The next one goes along like a file.
  const name = await attachClip(page, "audio");
  expect(name).toMatch(/^audio-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.(?:m4a|webm)$/);
  await expect(pending(page, name)).toHaveAttribute("data-status", "ready");
  const reads = contentReads(bensPage);
  await sendMessage(page, "Hör mal");

  // Ben sees how long it is before anything of it is loaded, and hears it after a click.
  const received = messageAt(bensPage, 1);
  await expect(received.getByTestId("message-body")).toHaveText("Hör mal");
  const clip = player(received);
  await expect(clip).toHaveAttribute("data-kind", "audio");
  await expect(clip).toHaveAttribute("data-playing", "false");
  await expect(clip.getByTestId("media-clock")).toHaveText(/^0:00 von 0:0[12]$/);
  expect(reads()).toBe(0);
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);
  expect(reads()).toBeGreaterThan(0);
  // At its end it stops and can be played again from the start.
  await expect(clip).toHaveAttribute("data-playing", "false");
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);
});

test("a video shows its picture while it is recorded, and what plays stops for the next clip", async ({
  page,
  newSession,
}) => {
  await watchDevices(page);
  const { bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Der neue Raum");
  await openThread(page, inHistory(page, 1));
  const composer = thread(page);

  // In the thread: the picture of the camera, then the clip itself, once more, and into the reply.
  await composer.getByTestId("composer-record-video").click();
  const panel = clipPanel(composer);
  await expect(panel).toHaveAttribute("data-phase", "recording");
  expect(await usedDevices(page)).toEqual(["audio", "video"]);
  const preview = panel.getByTestId("clip-preview");
  await expect.poll(() => preview.evaluate((element: HTMLVideoElement) => element.videoHeight)).toBe(720);
  // Only one recording at a time, wherever it is.
  await expect(page.getByTestId("composer-record-audio").first()).toBeDisabled();
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await panel.getByTestId("clip-stop").click();
  await expect(panel).toHaveAttribute("data-phase", "review");
  expect(await usedDevices(page)).toEqual([]);
  await panel.getByTestId("clip-again").click();
  await expect(panel).toHaveAttribute("data-phase", "recording");
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await panel.getByTestId("clip-stop").click();
  await expect(panel).toHaveAttribute("data-phase", "review");
  await panel.getByTestId("clip-attach").click();
  await expect(composer.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  await composer.getByTestId("composer-send").click();
  // A second one, only sound, in the conversation.
  await expect(replyAt(page, 1)).toBeVisible();
  await page.getByTestId("thread-close").click();
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  await page.getByTestId("composer-send").click();

  await openThread(bensPage, inHistory(bensPage, 1));
  const video = player(replyAt(bensPage, 1));
  const sound = player(inHistory(bensPage, 2));
  await expect(video).toHaveAttribute("data-kind", "video");
  await video.getByTestId("media-toggle").click();
  await expectPlays(video);
  const picture = video.getByTestId("media-element");
  expect(await picture.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(1280);
  await sound.getByTestId("media-toggle").click();
  await expectPlays(sound);
  await expect(video).toHaveAttribute("data-playing", "false");

  // The speed goes for every clip in the tab.
  await sound.getByTestId("media-speed").click();
  await expect(sound.getByTestId("media-speed")).toHaveText("1,5×");
  await expect(video.getByTestId("media-speed")).toHaveText("1,5×");
  expect(await picture.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(1.5);

  // Full screen shows the browser's own controls, and the player's again afterwards.
  await video.getByTestId("media-fullscreen").click();
  await expect.poll(() => bensPage.evaluate(() => document.fullscreenElement?.tagName)).toBe("VIDEO");
  await expect(picture).toHaveJSProperty("controls", true);
  await bensPage.evaluate(() => document.exitFullscreen());
  await expect(picture).toHaveJSProperty("controls", false);
});

test("a recording ends by itself after five minutes and says so", async ({ page }) => {
  await watchDevices(page);
  await page.clock.install();
  await signUp(page, newPerson());
  await createSpace(page);
  await page.getByTestId("composer-record-audio").click();
  const panel = clipPanel(page);
  const status = page.getByTestId("clip-status");
  await expect(panel).toHaveAttribute("data-phase", "recording");
  await expect(status).toHaveText("Aufnahme läuft");

  await page.clock.fastForward("04:01");
  await expect(status).toHaveText("Noch eine Minute");
  await expect(panel.getByTestId("clip-left")).toContainText(/noch 0:5\d/);
  expect(await usedDevices(page)).toEqual(["audio"]);
  await page.clock.fastForward("00:51");
  await expect(status).toHaveText("Noch 10 Sekunden");
  await page.clock.fastForward("00:10");
  await expect(panel).toHaveAttribute("data-phase", "review");
  await expect(panel.getByTestId("clip-ended")).toHaveAttribute("data-reason", "limit");
  await expect(panel.getByTestId("clip-ended")).toContainText("5 Minuten");
  expect(await usedDevices(page)).toEqual([]);
});

test("without access to the devices the composer says so, and the text goes out all the same", async ({ page }) => {
  const access = await refuseDevices(page);
  await signUp(page, newPerson());
  await createSpace(page);
  await page.getByTestId("composer-record-audio").click();
  const failed = page.getByTestId("clip-failed");
  await expect(failed).toHaveAttribute("data-reason", "denied");
  await expect(failed).toContainText("Mikrofon");
  await sendMessage(page, "Dann eben schriftlich");

  // Once the person has allowed it in the browser, the same place tries again.
  await access.allow();
  await failed.getByTestId("clip-retry").click();
  await expect(clipPanel(page)).toHaveAttribute("data-phase", "recording");
  await clipPanel(page).getByTestId("clip-discard").click();
  await expect(clipPanel(page)).toHaveCount(0);
});

test("recording and playing work with the keyboard, and what is on the screen has a name", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await page.getByRole("button", { name: "Audio aufnehmen", exact: true }).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("group", { name: "Audioaufnahme" });
  // Focus goes to what comes next, not to the start of the page.
  await expect(panel.getByRole("button", { name: "Aufnahme beenden" })).toBeFocused();
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("clip-status")).toContainText("Die Aufnahme ist fertig");
  const play = panel.getByRole("button", { name: /^audio-.+ abspielen$/ });
  await expect(play).toBeFocused();
  await page.keyboard.press("Space");
  await expectPlays(player(panel));
  await panel.getByRole("button", { name: "Anhängen" }).focus();
  await page.keyboard.press("Enter");
  // The panel is gone: the text field takes over.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  await sendMessage(page, "Zum Nachhören");

  const clip = player(messageAt(page, 1));
  await expect(clip).toHaveRole("group");
  await expect(clip).toHaveAccessibleName(/^audio-/);
  const position = clip.getByRole("slider", { name: "Position" });
  await expect(position).toHaveAttribute("aria-valuetext", /^0:00 von 0:0[12]$/);
  await position.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => positionOf(clip)).toBeGreaterThanOrEqual(1);
  await page.keyboard.press("Home");
  await expect.poll(() => positionOf(clip)).toBe(0);
  await expect(clip.getByRole("button", { name: "Geschwindigkeit: 1-fach" })).toBeVisible();
  await clip.getByRole("button", { name: "Ton ausschalten" }).click();
  await expect(clip.getByRole("button", { name: "Ton einschalten" })).toBeVisible();
  await expect(clip.getByRole("slider", { name: "Lautstärke" })).toHaveAttribute("aria-valuetext", /^0\s%$/);
});

test("a recording ends when its conversation is left or its page hidden, and the clip waits there", async ({
  page,
}) => {
  await watchDevices(page);
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const other = await createChannel(page, space, `anderswo-${unique()}`);
  await page.reload();
  await openConversation(page, main.name);
  const panel = clipPanel(page);

  await page.getByTestId("composer-record-video").click();
  await expect(panel).toHaveAttribute("data-phase", "recording");
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await openConversation(page, other.name);
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await expect(panel).toHaveCount(0);
  await openConversation(page, main.name);
  await expect(panel).toHaveAttribute("data-phase", "review");
  await expect(panel.getByTestId("clip-ended")).toHaveAttribute("data-reason", "left");

  // Another tab over the page: the camera would run without anybody seeing it.
  await panel.getByTestId("clip-again").click();
  await expect(panel).toHaveAttribute("data-phase", "recording");
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(panel).toHaveAttribute("data-phase", "review");
  await expect(panel.getByTestId("clip-ended")).toHaveAttribute("data-reason", "hidden");
  expect(await usedDevices(page)).toEqual([]);
});

test("a call ends the recording, and nothing is recorded during a call", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  const record = page.getByTestId("composer-record-audio");
  await record.click();
  await expect(clipPanel(page)).toHaveAttribute("data-phase", "recording");
  await expect(clipPanel(page).getByTestId("clip-elapsed")).toHaveText("0:01");
  await page.getByTestId("call-start").click();
  await expect(clipPanel(page).getByTestId("clip-ended")).toHaveAttribute("data-reason", "call");
  await expect(page.getByTestId("call-stage")).toHaveAttribute("data-status", "live", { timeout: 30_000 });
  await clipPanel(page).getByTestId("clip-discard").click();
  await expect(record).toBeDisabled();
  await expect(record).toHaveAccessibleName(/während eines Anrufs/);
  await expect(page.getByTestId("composer-record-video")).toBeDisabled();
  await page.getByTestId("call-leave").click();
  await expect(record).toBeEnabled();
});

test("an uploaded file plays in place only if the server recognizes it", { tag: "@stores" }, async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  // What a program recorded elsewhere: the bytes of a clip under another name, chosen as a file.
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  const first = await sendMessage(page, "Aufgenommen");
  const recorded = await player(first).getByTestId("attachment-download").getAttribute("href");
  const buffer = await (await page.request.get(recorded ?? "")).body();
  const upload = { name: "Interview.bin", mimeType: "application/octet-stream", buffer };
  const disguised = { ...textFile("Film.mp4", "<!doctype html><script>alert(1)</script>"), mimeType: "video/mp4" };
  await attach(page, [upload, disguised]);
  await expect(pending(page, upload.name)).toHaveAttribute("data-status", "ready");
  await expect(pending(page, disguised.name)).toHaveAttribute("data-status", "ready");
  const sent = await sendMessage(page, "Zwei Dateien");
  await expect(player(sent)).toHaveCount(1);
  await expect(player(sent).getByTestId("attachment-name")).toHaveText(upload.name);
  await expect(card(sent, disguised.name)).toHaveAttribute("data-status", "released");
  await player(sent).getByTestId("media-toggle").click();
  await expectPlays(player(sent));

  // The object storage answers with the type the server recognized, in parts, and tells the browser not to guess.
  const address = await player(sent).getByTestId("media-element").getAttribute("src");
  const part = await page.request.get(address ?? "", { headers: { Range: "bytes=0-9" } });
  expect(new URL(part.url()).origin).toBe(FILES_ORIGIN);
  expect(part.status()).toBe(206);
  expect((await part.body()).length).toBe(10);
  expect(part.headers()["content-type"]).toMatch(/^audio\/(?:mp4|webm)$/);
  expect(part.headers()["content-disposition"]).toMatch(/^inline;/);
  expect(part.headers()["x-content-type-options"]).toBe("nosniff");
  // The button to download leads to the same bytes as a file to save.
  const saved = await page.request.get(
    (await player(sent).getByTestId("attachment-download").getAttribute("href")) ?? "",
  );
  expect(saved.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect((await saved.body()).equals(buffer)).toBe(true);
  const otherAddress = await card(sent, disguised.name).getByTestId("attachment-download").getAttribute("href");
  const other = await page.request.get(otherAddress ?? "");
  expect(other.headers()["content-type"]).toBe("application/octet-stream");
  expect(other.headers()["content-disposition"]).toMatch(/^attachment;/);
  expect(other.headers()["x-content-type-options"]).toBe("nosniff");
});

test("the desktop app plays clips and offers no recording", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // Its window has no access to microphone and camera yet (docs/specification.md 9).
  await inDesktopApp(bensPage);
  await bensPage.reload();
  await openView(bensPage, "members");
  await openConversation(bensPage, main.name);
  await expectConversation(bensPage, main.name);
  await expect(bensPage.getByTestId("composer-attach")).toBeVisible();
  await expect(bensPage.getByTestId("composer-record-audio")).toHaveCount(0);
  await expect(bensPage.getByTestId("composer-record-video")).toHaveCount(0);
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  await sendMessage(page, "Auch für die App");
  await expect(player(messageAt(bensPage, 1))).toHaveAttribute("data-kind", "audio");
});

test.describe("on a phone", () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices["Pixel 7"];
  test.use({ userAgent, deviceScaleFactor, isMobile, hasTouch });

  test("a clip is recorded, sent and played by touch, and everything on it takes a finger", async ({ page }) => {
    await signUp(page, newPerson());
    await createSpace(page);
    await page.setViewportSize(viewport);
    // The composer is one line high until somebody writes in it; the buttons to record come with the field.
    await page.getByTestId("composer-input").tap();
    await page.getByTestId("composer-record-video").tap();
    const panel = clipPanel(page);
    await expect(panel).toHaveAttribute("data-phase", "recording");
    await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
    await expectFingers(panel);
    await panel.getByTestId("clip-stop").tap();
    await expect(panel).toHaveAttribute("data-phase", "review");
    await expectFingers(panel);
    await panel.getByTestId("clip-attach").tap();
    await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
    await page.getByTestId("composer-send").tap();

    const clip = player(messageAt(page, 1));
    await expect(clip).toHaveAttribute("data-kind", "video");
    await expectFingers(clip);
    // The phone has keys for the volume.
    await expect(clip.getByTestId("media-volume")).toBeHidden();
    await clip.getByTestId("media-stage").tap();
    await expectPlays(clip);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
