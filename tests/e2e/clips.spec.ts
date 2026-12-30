import { randomUUID } from "node:crypto";
import { devices, type Locator, type Page } from "@playwright/test";
import {
  apiError,
  cancelAlert,
  confirmAlert,
  createSpace,
  expectShell,
  openView,
  signOut,
  signUp,
} from "./support/app.ts";
import {
  archiveChannel,
  call,
  changeChannel,
  createChannel,
  expectConversation,
  history,
  joinChannel,
  mainChannel,
  messageAt,
  openConversation,
  postMessages,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import {
  addressOf,
  attachClip,
  clipPanel,
  expectDiscarded,
  expectPlays,
  player,
  positionOf,
  recordClip,
  watchDiscards,
} from "./support/clips.ts";
import { expectField } from "./support/composer.ts";
import { fileRow } from "./support/conversation.ts";
import { answerMedia, deliver, desktopOf, inDesktopApp } from "./support/desktop.ts";
import { holdDevices, unplug, usedDevices, watchDevices } from "./support/devices.ts";
import { attach, card, FILES_ORIGIN, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, mainInput, openThread, replyAt, thread } from "./support/interaction.ts";
import { newPerson, signIn } from "./support/sign-in.ts";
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

const THREAD_URL = /\/messages\/[^/]+\/thread$/;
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

/** The page lies behind another tab, or in front again. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

/** What plays here goes on from the start again at its end, however short it is. */
async function repeat(clip: Locator): Promise<void> {
  await clip.getByTestId("media-element").evaluate((element: HTMLMediaElement) => {
    element.loop = true;
  });
}

/** The browser reports that it cannot go on, as after an address that has run out. */
async function breakOff(clip: Locator): Promise<void> {
  await clip.getByTestId("media-element").evaluate((element) => element.dispatchEvent(new Event("error")));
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

  // While it is recorded, the time that is left is there to read. No message goes out without the clip, and the composer
  // says why.
  await page.getByTestId("composer-record-audio").click();
  const panel = clipPanel(page);
  await expect(panel).toHaveAttribute("data-phase", "recording");
  expect(await usedDevices(page)).toEqual(["audio"]);
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await expect(panel.getByTestId("clip-left")).toContainText("4:59");
  await input.fill("Hör mal");
  const send = page.getByTestId("composer-send");
  const hint = page.getByTestId("composer-clip-hint");
  await expect(send).toBeDisabled();
  await expect(hint).toBeVisible();
  await expect(send).toHaveAccessibleDescription((await hint.textContent()) ?? "");
  // A command takes no clip along and does not wait for it.
  await input.fill("/me hört zu");
  await expect(send).toBeEnabled();
  await expect(hint).toHaveCount(0);
  await input.fill("Hör mal");
  await expect(hint).toBeVisible();
  await input.press("Enter");
  await expectField(input).toHaveValue("Hör mal");
  await panel.getByTestId("clip-stop").click();
  await expect(panel).toHaveAttribute("data-phase", "review");
  // The microphone is off as soon as the recording has ended.
  expect(await usedDevices(page)).toEqual([]);
  await expect(page.getByTestId("composer-record-audio")).toHaveAccessibleName(/letzte Aufnahme/);

  // Listened to and discarded: nothing is left of it.
  await panel.getByTestId("media-toggle").click();
  await expectPlays(player(panel));
  await panel.getByTestId("clip-discard").click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("pending-attachment")).toHaveCount(0);
  await expect(hint).toHaveCount(0);
  await expect(send).toBeEnabled();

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
  // What is set there goes for the players too, and for every clip.
  await picture.evaluate((element: HTMLVideoElement) => {
    element.muted = true;
    element.playbackRate = 2;
  });
  await bensPage.evaluate(() => document.exitFullscreen());
  await expect(picture).toHaveJSProperty("controls", false);
  for (const shown of [video, sound]) {
    await expect(shown.getByTestId("media-mute")).toHaveAccessibleName("Ton einschalten");
    await expect(shown.getByTestId("media-speed")).toHaveText("2×");
    await expect(shown.getByTestId("media-element")).toHaveJSProperty("muted", true);
  }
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
  // The recorder does not follow the page's clock: it needs a real moment to have recorded anything.
  await expect(panel.getByTestId("clip-elapsed")).toHaveText(/^0:0[1-9]$/);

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

  // Once the person has allowed it in the browser, the same place tries again, not while a thread records.
  await access.allow();
  const retry = failed.getByTestId("clip-retry");
  await openThread(page, inHistory(page, 1));
  await thread(page).getByTestId("composer-record-audio").click();
  await expect(clipPanel(thread(page))).toHaveAttribute("data-phase", "recording");
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveAccessibleName("Erneut versuchen (es läuft schon eine Aufnahme)");
  await page.getByTestId("thread-close").click();
  await retry.click();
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
  await setHidden(page, true);
  await expect(panel).toHaveAttribute("data-phase", "review");
  await expect(panel.getByTestId("clip-ended")).toHaveAttribute("data-reason", "hidden");
  expect(await usedDevices(page)).toEqual([]);
});

test("a clip that waits does not outlive the session", async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await recordClip(page, "audio");
  guard.allowSignedOut();
  await signOut(page);

  // Whoever signs in next, in another tab, and goes back in this one, finds nothing of it.
  const next = await page.context().newPage();
  await next.goto("/sign-in");
  await signIn(next, person);
  await expectShell(next, person);
  await page.goBack();
  await expectConversation(page, main.name);
  await expect(page.getByTestId("composer-record-audio")).toBeEnabled();
  await expect(clipPanel(page)).toHaveCount(0);
});

test("arrow up opens no message while a clip waits", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await expectConversation(page, main.name);
  await sendMessage(page, "Schon gesendet");
  const input = mainInput(page);
  const editor = page.getByTestId("message-editor");

  // The clip stands above the field: the composer is not empty, although nothing is written in it.
  const clip = await recordClip(page, "audio");
  await input.press("ArrowUp");
  await expect(input).toBeFocused();
  await expect(editor).toHaveCount(0);

  await clip.getByTestId("clip-discard").click();
  await expect(clip).toHaveCount(0);
  await input.press("ArrowUp");
  await expect(messageAt(page, 1).getByTestId("message-editor-input")).toBeFocused();
});

test("a clip goes with the draft it waits with, and only after a question that names it", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await openThread(page, await sendMessage(page, "Wer kommt mit?"));
  const conversation = page.getByTestId("conversation");
  await recordClip(thread(page), "audio");
  await recordClip(conversation, "audio");
  await mainInput(page).fill("Dazu später mehr");

  await page.getByTestId("nav-drafts").click();
  const row = page.getByTestId("draft-row");
  await expect(row).toHaveCount(1);
  await row.getByTestId("draft-delete").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("Aufnahme");
  await cancelAlert(page);
  await row.getByTestId("draft-open").click();
  await expect(clipPanel(conversation)).toHaveAttribute("data-phase", "review");

  await page.getByTestId("nav-drafts").click();
  await row.getByTestId("draft-delete").click();
  await confirmAlert(page);
  await expect(row).toHaveCount(0);
  // The clip in the thread belongs to no draft that was deleted.
  await openConversation(page, main.name);
  await expectField(mainInput(page)).toHaveValue("");
  await expect(clipPanel(conversation)).toHaveCount(0);
  await openThread(page, inHistory(page, 1));
  await expect(clipPanel(thread(page))).toHaveAttribute("data-phase", "review");
});

test("a recording ends under a thread that covers it, without one of its devices and at the largest size", async ({
  page,
}) => {
  await watchDevices(page);
  await page.addInitScript(() => {
    const { MediaRecorder: Original } = window;
    window.MediaRecorder = class extends Original {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        super(stream, options);
        Object.assign(window, { nachoE2eRecorder: this });
      }
    };
  });
  await signUp(page, newPerson());
  await createSpace(page);
  await sendMessage(page, "Der neue Raum");
  const composer = page.getByTestId("composer").first();
  const panel = clipPanel(composer);
  const ended = panel.getByTestId("clip-ended");

  // A video without its sound would go on and on.
  await composer.getByTestId("composer-record-video").click();
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await unplug(page, "audio");
  await expect(ended).toHaveAttribute("data-reason", "device");
  expect(await usedDevices(page)).toEqual([]);

  // And if the browser cannot read the recording again to finish it, it is still there.
  await panel.getByTestId("clip-again").click();
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await page.evaluate(() => {
    Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException("Out of memory", "NotReadableError"));
    const { nachoE2eRecorder } = window as unknown as { nachoE2eRecorder: MediaRecorder };
    // A piece that says it is as large as a file may be.
    const data = Object.defineProperty(new Blob([]), "size", { value: 100 * 1024 * 1024 });
    nachoE2eRecorder.dispatchEvent(Object.assign(new Event("dataavailable"), { data }));
  });
  await expect(ended).toHaveAttribute("data-reason", "size");
  expect(await usedDevices(page)).toEqual([]);

  // In a narrow window the thread lies over the conversation, whose composer stays where it is.
  await page.setViewportSize({ width: 390, height: 780 });
  await panel.getByTestId("clip-again").click();
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await openThread(page, inHistory(page, 1));
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await page.getByTestId("thread-close").click();
  await expect(ended).toHaveAttribute("data-reason", "left");

  // So does the list of files.
  await panel.getByTestId("clip-again").click();
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(page.getByTestId("files")).toBeVisible();
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await page.getByTestId("files-close").click();
  await expect(ended).toHaveAttribute("data-reason", "left");
});

test("access that is given too late records nothing", async ({ page }) => {
  await watchDevices(page);
  const access = await holdDevices(page);
  await signUp(page, newPerson());
  await createSpace(page);
  const panel = clipPanel(page);

  // Another tab lies over the page by then.
  await access.hold();
  await page.getByTestId("composer-record-video").click();
  await expect(panel).toHaveAttribute("data-phase", "asking");
  await setHidden(page, true);
  await access.answer();
  await expect(panel).toHaveCount(0);
  expect(await usedDevices(page)).toEqual([]);
  await setHidden(page, false);

  // Or a call has begun, and be it over by then: nobody expects a recording any more.
  await access.hold();
  await page.getByTestId("composer-record-video").click();
  await expect(panel).toHaveAttribute("data-phase", "asking");
  await page.getByTestId("call-start").click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("call-stage")).toHaveAttribute("data-status", "live", { timeout: 30_000 });
  // The call is live a moment before its microphone is on.
  await expect.poll(() => usedDevices(page)).toEqual(["audio"]);
  await page.getByTestId("call-leave").click();
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await expect(page.getByTestId("composer-record-video")).toBeEnabled();
  await access.answer();
  expect(await usedDevices(page)).toEqual([]);
  await expect(panel).toHaveCount(0);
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
  const again = clipPanel(page).getByTestId("clip-again");
  await expect(again).toBeDisabled();
  await expect(again).toHaveAccessibleName(/^Neu aufnehmen \(während eines Anrufs/);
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

  // The list of files says of each what a click does.
  await page.getByTestId("conversation-files").click();
  await expect(fileRow(page, upload.name).getByTestId("file-link")).toHaveAttribute("title", /öffnen$/);
  await expect(fileRow(page, disguised.name).getByTestId("file-link")).toHaveAttribute("title", /herunterladen$/);
});

test("what plays goes on while the history is scrolled, and once more after an address that has run out", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  const sent = await sendMessage(page, "Zum Nebenbeihören");
  const clip = player(sent);
  await repeat(clip);
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);

  // The rest of its surroundings leaves the page.
  const texts = Array.from({ length: 45 }, (_, index) => `Nachricht ${index + 1}\nmit\nvier\nZeilen`);
  await postMessages(page, await mainChannel(page, space), texts);
  await expect(inHistory(page, 46)).toBeVisible();
  await expect(inHistory(page, 3)).toHaveCount(0);
  await expect(clip).toHaveAttribute("data-playing", "true");
  await expect(clip).not.toBeInViewport();

  // The first error asks for the file again, and it goes on. In sight, because only what plays stays without that.
  await clip.scrollIntoViewIfNeeded();
  const reads = contentReads(page);
  await breakOff(clip);
  await expect.poll(reads).toBe(1);
  await expectPlays(clip);
  await expect(clip.getByTestId("media-failed")).toHaveCount(0);
  // One that comes back at once has another reason. A click then tries it once more.
  await breakOff(clip);
  await expect(clip.getByTestId("media-failed")).toBeVisible();
  await expect(clip).toHaveAttribute("data-playing", "false");
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);
  await expect(clip.getByTestId("media-failed")).toHaveCount(0);
  expect(reads()).toBe(2);
});

test("a forwarded clip says how long it is, plays in its block and goes on while the history is scrolled", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  const sent = await sendMessage(page, "Für alle");
  await expect(player(sent)).toBeVisible();
  const messageId = await sent.getAttribute("data-message-id");
  await call(page, "POST", `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages`, {
    body: "",
    clientId: randomUUID(),
    forward: { messageId },
  });
  // The file arrives as a copy of its own, a moment after the message.
  const clip = player(messageAt(page, 2).getByTestId("forwarded"));
  await expect(clip.getByTestId("media-clock")).toHaveText(/^0:00 von 0:0[12]$/, { timeout: 20_000 });
  await repeat(clip);
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);

  // At the end of the history, where it follows: a click that Playwright repeats because the button still moved brings
  // the button to another place in the view, which scrolls up like a person does.
  await page.getByTestId("history-scroller").evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight));
  await expect(history(page)).toHaveAttribute("data-at-bottom", "true");

  const texts = Array.from({ length: 45 }, (_, index) => `Nachricht ${index + 1}\nmit\nvier\nZeilen`);
  await postMessages(page, main, texts);
  await expect(inHistory(page, 47)).toBeVisible();
  await expect(inHistory(page, 4)).toHaveCount(0);
  await expect(clip).toHaveAttribute("data-playing", "true");
  await expect(clip).not.toBeInViewport();
});

test("a clip that nothing has scanned plays and says so", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  const clip = player(await sendMessage(page, "Ohne Prüfung"));
  await expect(clip.getByTestId("media-notice")).toHaveCount(0);

  // As an installation without a virus scanner answers, for a file whose length nobody has said either.
  await page.route(/\/conversations\/[^/]+\/messages\?/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({
      response: answer,
      body: (await answer.text())
        .replaceAll('"unscanned":false', '"unscanned":true')
        .replaceAll(/"durationMs":\d+/g, '"durationMs":null'),
    });
  });
  const reads = contentReads(page);
  await page.reload();
  await expect(clip.getByTestId("media-notice")).toHaveText("Nicht geprüft");
  // Nobody's browser opens it without a click.
  await expect(clip.getByTestId("media-clock")).toHaveText("0:00 von 0:00");
  await page.waitForLoadState("networkidle");
  expect(reads()).toBe(0);
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);
});

test("a clip that a server of the previous release answers with is a card, and its button saves the file", {
  tag: "@stores",
}, async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  const sent = await sendMessage(page, "Aus dem Rollout");
  const name = (await player(sent).getByTestId("attachment-name").textContent()) ?? "";

  // Such a server leaves out that the file plays; the next answer about the file comes from one that would play it.
  await page.route(/\/conversations\/[^/]+\/(?:messages|files)(?:\?|$)/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({
      response: answer,
      body: (await answer.text()).replaceAll(/"media":\{[^}]*\}/g, '"media":null'),
    });
  });
  await page.reload();
  await expect(card(sent, name)).toHaveAttribute("data-status", "released");
  await expect(player(sent)).toHaveCount(0);
  await page.getByTestId("conversation-files").click();
  const link = fileRow(page, name).getByTestId("file-link");
  await expect(link).toHaveAttribute("title", /herunterladen$/);
  for (const button of [card(sent, name).getByTestId("attachment-download"), link]) {
    const saved = await page.request.get((await button.getAttribute("href")) ?? "");
    expect(saved.ok()).toBe(true);
    expect(saved.headers()["content-disposition"]).toMatch(/^attachment;/);
  }
});

test("a clip that waits and one that plays hold back the reload to a new build", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const channel = await createChannel(page, space, `ablage-${unique()}`);
  await page.clock.install();
  await page.reload();
  await expectShell(page, person);
  await openConversation(page, channel.name);
  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  const clip = player(await sendMessage(page, "Zum Nebenbeihören"));
  await recordClip(page, "audio");
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });

  await page.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = page.waitForResponse("**/api/version");
  await page.clock.fastForward("05:00");
  await answered;
  await page.clock.fastForward("01:00");
  await expect(clipPanel(page)).toHaveAttribute("data-phase", "review");
  expect(loads).toBe(0);

  // Once archived, the channel has no composer any more, and nobody misses the clip there. The other one still plays.
  await repeat(clip);
  await clip.getByTestId("media-toggle").click();
  await expectPlays(clip);
  await archiveChannel(page, channel);
  await expect(page.getByTestId("archived-notice")).toBeVisible();
  await page.clock.fastForward("01:00");
  await expectPlays(clip);
  expect(loads).toBe(0);

  await clip.getByTestId("media-toggle").click();
  await expect(clip).toHaveAttribute("data-playing", "false");
  expect(loads).toBe(0);
  const reloaded = page.waitForEvent("load");
  await page.clock.fastForward("01:00");
  await reloaded;
  await expectShell(page, person);
});

test("where somebody may no longer post, their clip waits there until a new build, and the one in a thread stays", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `neues-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await sendMessage(page, "Wer kommt am Montag?");
  await watchDevices(bensPage);
  await watchDiscards(bensPage);
  await bensPage.clock.install();
  await bensPage.reload();
  await expectShell(bensPage, ben);
  await openConversation(bensPage, channel.name);
  await openThread(bensPage, inHistory(bensPage, 1));
  const conversation = bensPage.getByTestId("conversation");
  const channelsClip = clipPanel(conversation);
  const threadsClip = clipPanel(thread(bensPage));
  await recordClip(thread(bensPage), "audio");
  await conversation.getByTestId("composer-record-audio").click();
  await expect(channelsClip).toHaveAttribute("data-phase", "recording");
  await expect(channelsClip.getByTestId("clip-elapsed")).toHaveText("0:01");
  let loads = 0;
  bensPage.on("load", () => {
    loads += 1;
  });

  // The channel's composer goes in the middle of the recording, that of the thread stays.
  await changeChannel(page, channel, { postingRestricted: true });
  await expect(conversation.getByTestId("posting-notice")).toBeVisible();
  await expect(channelsClip).toHaveCount(0);
  expect(await usedDevices(bensPage)).toEqual([]);
  await expect(threadsClip).toHaveAttribute("data-phase", "review");
  await changeChannel(page, channel, { postingRestricted: false });
  await expect(channelsClip).toHaveAttribute("data-phase", "review");
  await expect(channelsClip.getByTestId("clip-ended")).toHaveAttribute("data-reason", "left");
  const address = await addressOf(channelsClip);
  await changeChannel(page, channel, { postingRestricted: true });
  await expect(channelsClip).toHaveCount(0);

  // The clip nobody can attach any more holds nothing up; the one in the thread does.
  await bensPage.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = bensPage.waitForResponse("**/api/version");
  await bensPage.clock.fastForward("05:00");
  await answered;
  const asked = bensPage.waitForResponse(THREAD_URL);
  await bensPage.clock.fastForward("01:00");
  await asked;
  // The page asks about one place after the other and discards at the end. Whoever may post again before that has a
  // composer again, and their clip rightly stays.
  await expectDiscarded(bensPage, address);
  await expect(threadsClip).toHaveAttribute("data-phase", "review");
  expect(loads).toBe(0);
  await changeChannel(page, channel, { postingRestricted: false });
  await expect(mainInput(bensPage)).toBeVisible();
  await expect(channelsClip).toHaveCount(0);

  // Without the right to reply, that one goes too.
  await changeChannel(page, channel, { postingRestricted: true, repliesRestricted: true });
  await expect(thread(bensPage).getByTestId("posting-notice")).toBeVisible();
  expect(loads).toBe(0);
  const reloaded = bensPage.waitForEvent("load");
  await bensPage.clock.fastForward("01:00");
  await reloaded;
  await expectShell(bensPage, ben);
});

test("a clip in a thread that is gone does not hold back the reload to a new build", async ({ page, guard }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await page.clock.install();
  await page.reload();
  await expectShell(page, person);
  await openConversation(page, main.name);
  await openThread(page, await sendMessage(page, "Wer kommt mit?"));
  await recordClip(thread(page), "audio");
  await page.getByTestId("thread-close").click();
  await expect(thread(page)).toHaveCount(0);

  // The server removes the message by the clock, days after it was sent: the test answers in its place.
  guard.allowStatus(404, THREAD_URL);
  await page.route(THREAD_URL, (route) => route.fulfill(apiError(404, "not_found")));
  await page.route("**/api/version", (route) => route.fulfill({ json: { build: "e2e-neuer-build" } }));
  const answered = page.waitForResponse("**/api/version");
  const reloaded = page.waitForEvent("load");
  await page.clock.fastForward("05:00");
  await answered;
  await page.clock.fastForward("01:00");
  await reloaded;
  await expectShell(page, person);
});

test("a desktop app without access to devices plays clips and offers no recording", async ({ page, newSession }) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  // An app of an earlier release, or on a system where it names no devices (docs/specification.md 3.16, 9).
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

test("the desktop app records clips once the person allows it, and a closed window ends the recording", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await watchDevices(page);
  await inDesktopApp(page, { media: "wait" });
  await page.reload();
  await expectConversation(page, main.name);
  await page.getByTestId("composer-record-audio").click();
  const panel = clipPanel(page);
  await expect(panel).toHaveAttribute("data-phase", "asking");
  await expect(panel).toContainText("Erlaube den Zugriff auf das Mikrofon.");
  await expect(panel).not.toContainText("Browser");

  // The window closed while the app asks: nothing opens after a late yes.
  await deliver(page, { type: "closed" });
  await expect(panel).toHaveCount(0);
  await answerMedia(page, "yes");
  expect((await desktopOf(page)).mediaOpened).toBe(0);

  await attachClip(page, "audio");
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
  await sendMessage(page, "Aus der App");
  const heard = player(messageAt(bensPage, 1));
  await expect(heard).toHaveAttribute("data-kind", "audio");
  await heard.getByTestId("media-toggle").click();
  await expectPlays(heard);

  // The camera goes off with the window, and what was recorded waits for the person.
  await page.getByTestId("composer-record-video").click();
  await expect(panel).toHaveAttribute("data-phase", "recording");
  await expect(panel.getByTestId("clip-elapsed")).toHaveText("0:01");
  expect(await usedDevices(page)).toEqual(["audio", "video"]);
  await deliver(page, { type: "closed" });
  await expect(panel).toHaveAttribute("data-phase", "review");
  await expect(panel.getByTestId("clip-ended")).toHaveAttribute("data-reason", "hidden");
  expect(await usedDevices(page)).toEqual([]);
  await panel.getByTestId("clip-attach").click();
  await expect(page.getByTestId("pending-attachment")).toHaveAttribute("data-status", "ready");
});

test("in the desktop app, a refused clip says whose question it was and how it goes on", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await inDesktopApp(page, { media: "no" });
  // The system's own question, behind the app's.
  const system = await refuseDevices(page);
  await page.reload();
  await page.getByTestId("composer-record-video").click();
  const failed = page.getByTestId("clip-failed");
  await expect(failed).toHaveAttribute("data-reason", "refused");
  await expect(failed).toContainText("dann fragt Nacho noch einmal");

  // The next click asks again.
  await answerMedia(page, "yes");
  await failed.getByTestId("clip-retry").click();
  await expect(failed).toHaveAttribute("data-reason", "denied");
  await expect(failed).toContainText("Datenschutzeinstellungen des Systems");
  await expect(failed).not.toContainText("Browser");
  expect((await desktopOf(page)).mediaAsked).toBe(2);

  await system.allow();
  await failed.getByTestId("clip-retry").click();
  await expect(clipPanel(page)).toHaveAttribute("data-phase", "recording");
  await clipPanel(page).getByTestId("clip-discard").click();
  await expect(clipPanel(page)).toHaveCount(0);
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
