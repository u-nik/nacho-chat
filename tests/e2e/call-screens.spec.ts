import type { Locator, Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility.ts";
import {
  allowAbruptLeave,
  callConnection,
  callOf,
  expectLive,
  FAKE_DEVICES,
  fakePicker,
  loudness,
  MEDIA,
  screenOf,
  screensOn,
  spaceWithThree,
} from "./support/calls.ts";
import { ownMemberId, spaceWithTwo } from "./support/chat.ts";
import { usedDevices, watchDevices } from "./support/devices.ts";
import { expect, test } from "./support/fixtures.ts";

// Showing a screen in a call (docs/specification.md 3.29); what Chromium hands out as one is drawn.
test.use({ launchOptions: FAKE_DEVICES });

const STAGE = '[data-testid="call-stage"]';

// A screen that has run for longer than CALL_SCREEN_SETTLE_MS (apps/web/src/constants/chat.ts) goes back for nobody.
const SETTLED = 6_000;

// After CALL_SCREEN_RETURN_MS (as above) without having got out again, a screen counts as lost.
const LOST = 13_000;

// What livekit-client logs when it sends a screen that does not tell its size, as one that is off already.
const NO_SIZE = "could not determine track dimensions";

// What livekit-client logs once it is back in the call after a full reconnect.
const BACK = /^connection state changed: reconnecting -> connected/;

// What it logs if something did not get out again then, and tells nobody.
const RESENT_NOT = /^error trying to re-publish tracks after reconnection/;

async function share(page: Page): Promise<void> {
  await page.getByTestId("call-screen").click();
  await expect(page.getByTestId("call-screen")).toHaveAttribute("data-on", "true", MEDIA);
}

/** From now on, no picture of the page tells its size: livekit-client waits a second for it before it sends one. */
async function hidesSizes(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = MediaStreamTrack.prototype.getSettings;
    MediaStreamTrack.prototype.getSettings = function (this: MediaStreamTrack): MediaTrackSettings {
      const settings = original.call(this);
      if (this.kind === "video") {
        delete settings.width;
        delete settings.height;
      }
      return settings;
    };
  });
}

/** The next picture that livekit-client looks at to send it is stopped in the browser's own bar at that moment. */
async function stopsNextPicture(page: Page): Promise<void> {
  await page.evaluate(() => {
    const original = MediaStreamTrack.prototype.getSettings;
    MediaStreamTrack.prototype.getSettings = function (this: MediaStreamTrack): MediaTrackSettings {
      const settings = original.call(this);
      if (this.kind === "video") {
        MediaStreamTrack.prototype.getSettings = original;
        this.stop();
        this.dispatchEvent(new Event("ended"));
      }
      return settings;
    };
  });
}

/** From now on, the page gets no picture out; what this returns lets them out again. */
async function sendsNoPicture(page: Page): Promise<() => Promise<void>> {
  const add = await page.evaluateHandle(() => {
    const original = RTCPeerConnection.prototype.addTransceiver;
    RTCPeerConnection.prototype.addTransceiver = function (this: RTCPeerConnection, track, init) {
      if (track instanceof MediaStreamTrack && track.kind === "video") {
        throw new DOMException("no picture", "InvalidStateError");
      }
      return original.call(this, track, init);
    };
    return original;
  });
  return () =>
    add.evaluate((original) => {
      RTCPeerConnection.prototype.addTransceiver = original;
    });
}

/** Waits until the picture of a screen goes on: one that is off stands still. */
async function expectMoving(screen: Locator): Promise<void> {
  const frames = () =>
    screen.locator("video").evaluate((video: HTMLVideoElement) => video.getVideoPlaybackQuality().totalVideoFrames);
  const before = await frames();
  await expect.poll(frames, MEDIA).toBeGreaterThan(before);
}

/** How many sounds a page gets from the others: their microphones, also while they are off, and those of their screens. */
function soundsOn(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLAudioElement>("[data-call-audio]")].filter(
        ({ srcObject }) =>
          srcObject instanceof MediaStream && srcObject.getAudioTracks().some((track) => track.readyState === "live"),
      ).length,
  );
}

async function boxOf(page: Page, memberId: string) {
  const box = await screenOf(page, memberId).boundingBox();
  if (box === null) {
    throw new Error("the screen is not to be seen");
  }
  return box;
}

test("two people show their screens, and a third sees both side by side, one of them large on a click", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { anna, ben, bensPage, cleosPage, annasId, bensId } = await spaceWithThree(page, newSession);
  await fakePicker(page, "Anna");
  await fakePicker(bensPage, "Ben");
  await Promise.all([page.reload(), bensPage.reload()]);
  await callOf(page, bensPage, cleosPage);

  await share(page);
  await expect(screenOf(cleosPage, annasId)).toBeVisible(MEDIA);
  // One screen, and nothing to choose between: a click does nothing, and the people stand beside it.
  await expect(cleosPage.getByTestId("call-area")).toHaveAttribute("data-layout", "beside");
  await expect(cleosPage.getByTestId("call-screen-size")).toHaveCount(0);

  await share(bensPage);
  await expect(screensOn(cleosPage, "large")).toHaveCount(2, MEDIA);
  await expect(screenOf(cleosPage, annasId)).toContainText(`${anna.name} teilt den Bildschirm`);
  await expect(screenOf(cleosPage, bensId)).toContainText(`${ben.name} teilt den Bildschirm`);
  const [annas, bens] = [await boxOf(cleosPage, annasId), await boxOf(cleosPage, bensId)];
  expect(Math.abs(annas.width - bens.width)).toBeLessThanOrEqual(1);
  expect(annas.y).toBe(bens.y);
  expect(bens.x).toBeGreaterThanOrEqual(annas.x + annas.width);
  // The people stand below, so that the screens have the full width.
  const strip = await cleosPage.getByTestId("call-strip").boundingBox();
  expect(strip?.y).toBeGreaterThanOrEqual(annas.y + annas.height);
  await expect(cleosPage.getByTestId("call-strip").getByTestId("call-tile")).toHaveCount(3);

  // Whoever shows one has the other's large and their own small.
  await expect(screenOf(page, bensId)).toHaveAttribute("data-size", "large", MEDIA);
  await expect(screenOf(page, annasId)).toHaveAttribute("data-size", "small");
  await expect(screenOf(page, annasId)).toContainText("Du teilst deinen Bildschirm");
  await screenOf(page, annasId).getByTestId("call-screen-size").click();
  await expect(screenOf(page, annasId)).toHaveAttribute("data-size", "large");
  await expect(screenOf(page, bensId)).toHaveAttribute("data-size", "small");
  // Large again, Ben's has nothing left to enlarge: with its button gone, the focus stays in the call.
  await screenOf(page, bensId).getByTestId("call-screen-size").focus();
  await page.keyboard.press("Enter");
  await expect(screenOf(page, bensId)).toHaveAttribute("data-size", "large");
  await expect(screenOf(page, bensId).getByTestId("call-screen-size")).toHaveCount(0);
  await expect(page.getByTestId("call-area").locator(":focus")).toHaveCount(1);

  for (const colorScheme of ["light", "dark"] as const) {
    await cleosPage.emulateMedia({ colorScheme });
    await expectAccessible(cleosPage, STAGE);
  }

  // By mouse: large, the other one instead, and back.
  const sizeOf = (memberId: string) => screenOf(cleosPage, memberId).getByTestId("call-screen-size");
  await sizeOf(bensId).click();
  await expect(screenOf(cleosPage, bensId)).toHaveAttribute("data-size", "large");
  await expect(screenOf(cleosPage, annasId)).toHaveAttribute("data-size", "small");
  await expectAccessible(cleosPage, STAGE);
  await sizeOf(annasId).click();
  await expect(screenOf(cleosPage, annasId)).toHaveAttribute("data-size", "large");
  await sizeOf(annasId).click();
  await expect(screensOn(cleosPage, "large")).toHaveCount(2);

  // By keyboard: the button keeps the focus wherever its screen goes.
  await sizeOf(annasId).focus();
  await cleosPage.keyboard.press("Enter");
  await expect(screenOf(cleosPage, bensId)).toHaveAttribute("data-size", "small");
  await expect(sizeOf(annasId)).toBeFocused();
  await cleosPage.keyboard.press("Enter");
  await expect(screensOn(cleosPage, "large")).toHaveCount(2);
  await expect(sizeOf(annasId)).toBeFocused();

  // In full screen, and back.
  await screenOf(cleosPage, bensId).getByTestId("call-screen-fullscreen").click();
  const inFullscreen = () =>
    cleosPage.evaluate(
      () =>
        document.fullscreenElement?.closest("[data-testid='call-screen-share']")?.getAttribute("data-member-id") ??
        null,
    );
  await expect.poll(inFullscreen).toBe(bensId);
  await cleosPage.evaluate(() => document.exitFullscreen());
  await expect.poll(inFullscreen).toBeNull();

  // When Ben stops, Anna's screen is alone again.
  await bensPage.getByTestId("call-screen").click();
  await expect(screensOn(cleosPage)).toHaveCount(1, MEDIA);
  await expect(cleosPage.getByTestId("call-area")).toHaveAttribute("data-layout", "beside");
});

test("a third person waits until one of two screens stops", async ({ page, newSession }) => {
  test.slow();
  const { anna, ben, bensPage, cleosPage, bensId, cleosId } = await spaceWithThree(page, newSession);
  const picker = await fakePicker(cleosPage, "Cleo");
  await cleosPage.reload();
  await callOf(page, bensPage, cleosPage);
  await share(page);
  await share(bensPage);
  await expect(screensOn(cleosPage)).toHaveCount(2, MEDIA);

  await cleosPage.getByTestId("call-screen").click();
  const refusal = cleosPage.getByTestId("toast-call-screen_taken");
  await expect(refusal).toContainText(anna.name);
  await expect(refusal).toContainText(ben.name);
  // The browser has not even asked for a screen.
  expect(await picker.asked()).toBe(0);

  await page.getByTestId("call-screen").click();
  await expect(screensOn(cleosPage)).toHaveCount(1, MEDIA);
  await share(cleosPage);
  await expect(screenOf(page, cleosId)).toBeVisible(MEDIA);
  await expect(screenOf(page, bensId)).toBeVisible();
});

test("two who begin at the same moment never displace a screen that runs", async ({ page, newSession }) => {
  test.slow();
  const { bensPage, cleosPage, annasId } = await spaceWithThree(page, newSession);
  const newcomers = [
    { page: bensPage, picker: await fakePicker(bensPage, "Ben") },
    { page: cleosPage, picker: await fakePicker(cleosPage, "Cleo") },
  ];
  await Promise.all([bensPage.reload(), cleosPage.reload()]);
  await callOf(page, bensPage, cleosPage);
  await share(page);
  const began = Date.now();
  for (const { page: own, picker } of newcomers) {
    await expect(screenOf(own, annasId)).toBeVisible(MEDIA);
    await picker.hold();
    await own.getByTestId("call-screen").click();
    await expect.poll(picker.asked).toBe(1);
  }
  await expect.poll(() => Date.now() - began, { timeout: 2 * SETTLED }).toBeGreaterThan(SETTLED);
  await Promise.all(newcomers.map(({ picker }) => picker.answer("screen")));

  // At least one of them is told why theirs does not show, whether they noticed before or after it went out.
  const told = async () => {
    const counts = await Promise.all(
      newcomers.map(({ page: own }) =>
        own.locator('[data-testid="toast-call-screen_taken"], [data-testid="toast-call-screen_taken_back"]').count(),
      ),
    );
    return counts.reduce((sum, count) => sum + count, 0);
  };
  await expect.poll(told, MEDIA).toBeGreaterThanOrEqual(1);
  const sharing = async () => {
    const states = await Promise.all(
      [page, bensPage, cleosPage].map((own) => own.getByTestId("call-screen").getAttribute("data-on")),
    );
    return states.filter((state) => state === "true").length;
  };
  await expect.poll(sharing, MEDIA).toBeLessThanOrEqual(2);
  await expect(page.getByTestId("call-screen")).toHaveAttribute("data-on", "true");
  await expect(screenOf(bensPage, annasId)).toBeVisible();
  await expect(screenOf(cleosPage, annasId)).toBeVisible();
});

test("a screen stopped in the browser's own bar while the call reconnects shows for nobody", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  guard.allowConsole(new RegExp(`^${NO_SIZE}`));
  const { bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(bensPage, "Ben");
  const connection = await callConnection(bensPage, guard);
  await bensPage.reload();
  await callOf(page, bensPage);
  await connection.cut();
  await bensPage.getByTestId("call-screen").click();
  await expect.poll(picker.asked).toBe(1);
  await picker.stop();
  await picker.hold();
  // livekit-client looks for the size of the screen, which is off by then: from here on it goes out.
  const sending = bensPage.waitForEvent("console", (message) => message.text().startsWith(NO_SIZE));
  connection.restore();
  await sending;
  const began = Date.now();
  await expect.poll(() => Date.now() - began, { timeout: 2 * SETTLED }).toBeGreaterThan(SETTLED);
  await expect(bensPage.getByTestId("call-screen")).toHaveAttribute("data-on", "false");
  await expect(page.getByTestId("call-screen-share")).toHaveCount(0);
  // The button asks again, once the first choice is dealt with.
  await expect
    .poll(async () => {
      await bensPage.getByTestId("call-screen").click();
      return picker.asked();
    })
    .toBe(2);
});

test("whoever comes back after a long outage takes their screen back if two others show theirs", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage, cleosPage, annasId, bensId, cleosId } = await spaceWithThree(page, newSession);
  const connection = await callConnection(bensPage, guard);
  await bensPage.reload();
  await callOf(page, bensPage, cleosPage);
  await share(page);
  await share(bensPage);
  await expect(screensOn(cleosPage)).toHaveCount(2, MEDIA);

  await connection.cut({ media: true });
  await expect(screenOf(cleosPage, bensId)).toHaveCount(0, MEDIA);
  await share(cleosPage);
  const began = Date.now();
  await expect.poll(() => Date.now() - began, { timeout: 2 * SETTLED }).toBeGreaterThan(SETTLED);
  connection.restore();
  await expect(bensPage.getByTestId("toast-call-screen_taken_back")).toBeVisible(MEDIA);
  await expect(bensPage.getByTestId("call-screen")).toHaveAttribute("data-on", "false");
  for (const own of [page, bensPage, cleosPage]) {
    await expect(screenOf(own, annasId)).toBeVisible(MEDIA);
    await expect(screenOf(own, cleosId)).toBeVisible(MEDIA);
    await expect(screensOn(own)).toHaveCount(2);
  }
});

test("a screen that does not get out again after an outage goes off, and the person hears of it", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  await fakePicker(bensPage, "Ben");
  await watchDevices(bensPage);
  const connection = await callConnection(bensPage, guard);
  guard.allowConsole(RESENT_NOT);
  await bensPage.reload();
  await callOf(page, bensPage);
  await share(bensPage);
  await expect(screensOn(page)).toHaveCount(1, MEDIA);

  const restore = await sendsNoPicture(bensPage);
  await connection.cut({ media: true });
  connection.restore();
  await expect(bensPage.getByTestId("toast-call-screen_lost")).toBeVisible({ timeout: MEDIA.timeout + LOST });
  await expect(bensPage.getByTestId("call-screen")).toHaveAttribute("data-on", "false");
  await expect.poll(() => usedDevices(bensPage)).toEqual(["audio"]);
  await expect(screensOn(page)).toHaveCount(0, MEDIA);

  await restore();
  await share(bensPage);
  await expect(screensOn(page)).toHaveCount(1, MEDIA);
});

test("a screen that takes a moment to get out again after an outage comes back, even if the microphone does not", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  await fakePicker(bensPage, "Ben");
  const connection = await callConnection(bensPage, guard);
  guard.allowConsole(RESENT_NOT);
  guard.allowConsole(new RegExp(`^${NO_SIZE}`));
  await bensPage.reload();
  await callOf(page, bensPage);
  await share(bensPage);
  await expect(screensOn(page)).toHaveCount(1, MEDIA);

  await hidesSizes(bensPage);
  await bensPage.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("another program holds it", "NotReadableError");
    };
  });
  const back = bensPage.waitForEvent("console", { predicate: (message) => BACK.test(message.text()), ...MEDIA });
  await connection.cut({ media: true });
  connection.restore();
  await back;
  const began = Date.now();
  await expect.poll(() => Date.now() - began, { timeout: 2 * LOST }).toBeGreaterThan(LOST);
  await expect(bensPage.getByTestId("toast-call-screen_lost")).toHaveCount(0);
  await expect(bensPage.getByTestId("call-screen")).toHaveAttribute("data-on", "true");
  await expect(screensOn(page)).toHaveCount(1, MEDIA);
  await expectMoving(screensOn(page));
});

test("a screen that is stopped just as it goes out again after an outage shows for nobody", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  await fakePicker(bensPage, "Ben");
  const connection = await callConnection(bensPage, guard);
  guard.allowConsole(new RegExp(`^${NO_SIZE}`));
  await bensPage.reload();
  await callOf(page, bensPage);
  await share(bensPage);
  await expect(screensOn(page)).toHaveCount(1, MEDIA);

  await stopsNextPicture(bensPage);
  const back = bensPage.waitForEvent("console", { predicate: (message) => BACK.test(message.text()), ...MEDIA });
  await connection.cut({ media: true });
  connection.restore();
  await back;
  const began = Date.now();
  await expect.poll(() => Date.now() - began, { timeout: 2 * LOST }).toBeGreaterThan(LOST);
  await expect(bensPage.getByTestId("call-screen")).toHaveAttribute("data-on", "false");
  await expect(bensPage.getByTestId("toast-call-screen_lost")).toHaveCount(0);
  await expect(page.getByTestId("call-screen-share")).toHaveCount(0);
});

test("a screen chosen while the one before goes out again after an outage takes its place", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(bensPage, "Ben");
  const connection = await callConnection(bensPage, guard);
  guard.allowConsole(new RegExp(`^${NO_SIZE}`));
  await bensPage.reload();
  await callOf(page, bensPage);
  await share(bensPage);
  await expect(screensOn(page)).toHaveCount(1, MEDIA);

  // Ben sees for a moment that the screen is off, and shares it again.
  await picker.hold();
  await hidesSizes(bensPage);
  await bensPage.getByTestId("call-screen").evaluate((button: HTMLElement) => {
    const watch = new MutationObserver(() => {
      if (button.dataset.on === "false") {
        watch.disconnect();
        button.click();
      }
    });
    watch.observe(button, { attributes: true });
  });
  await connection.cut({ media: true });
  connection.restore();
  await expect.poll(() => picker.asked(), MEDIA).toBe(2);
  await expect(bensPage.getByTestId("call-screen")).toHaveAttribute("data-on", "true", MEDIA);
  await picker.answer("screen");
  // The one before is off from here on.
  const began = Date.now();
  await expect.poll(() => Date.now() - began, { timeout: 2 * SETTLED }).toBeGreaterThan(SETTLED);
  await expect(screensOn(page)).toHaveCount(1, MEDIA);
  await expectMoving(screensOn(page));
  await bensPage.getByTestId("call-screen").click();
  await expect(screensOn(page)).toHaveCount(0, MEDIA);
});

test("a screen whose window is minimized keeps its place, and nobody takes it meanwhile", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { bensPage, cleosPage, annasId, bensId } = await spaceWithThree(page, newSession);
  const picker = await fakePicker(bensPage, "Ben");
  await bensPage.reload();
  await callOf(page, bensPage, cleosPage);
  await share(page);
  await share(bensPage);
  await expect(screensOn(cleosPage)).toHaveCount(2, MEDIA);

  await picker.minimize();
  await expect(screenOf(cleosPage, bensId)).toHaveCount(0, MEDIA);
  await cleosPage.getByTestId("call-screen").click();
  await expect(cleosPage.getByTestId("toast-call-screen_taken")).toBeVisible();
  await expect(cleosPage.getByTestId("call-screen")).toHaveAttribute("data-on", "false");

  await picker.minimize(false);
  await expect(screenOf(cleosPage, bensId)).toBeVisible(MEDIA);
  await expect(screenOf(cleosPage, annasId)).toBeVisible();
});

test("where the call is narrow, one screen is large, and a tap swaps them", async ({ page, newSession }) => {
  test.slow();
  const { bensPage, cleosPage, annasId, bensId } = await spaceWithThree(page, newSession);
  await callOf(page, bensPage, cleosPage);
  await share(page);
  await expect(screenOf(cleosPage, annasId)).toBeVisible(MEDIA);
  await share(bensPage);
  await expect(screensOn(cleosPage, "large")).toHaveCount(2, MEDIA);

  for (const viewport of [
    { width: 900, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await cleosPage.setViewportSize(viewport);
    await expect(screensOn(cleosPage, "large")).toHaveCount(1);
    await expect(screenOf(cleosPage, annasId)).toHaveAttribute("data-size", "large");
    // On the small one, then on the large one: they change places either way.
    await screenOf(cleosPage, bensId).getByTestId("call-screen-size").click();
    await expect(screenOf(cleosPage, bensId)).toHaveAttribute("data-size", "large");
    await expect(screenOf(cleosPage, annasId)).toHaveAttribute("data-size", "small");
    await screenOf(cleosPage, bensId).getByTestId("call-screen-size").click();
    await expect(screenOf(cleosPage, annasId)).toHaveAttribute("data-size", "large");
    await expect(screenOf(cleosPage, bensId)).toHaveAttribute("data-size", "small");
    await expectAccessible(cleosPage, STAGE);
  }
});

test("the sound of a screen is muted for oneself alone", async ({ page, newSession }) => {
  test.slow();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);
  await fakePicker(page, "Anna", { sound: true });
  await page.reload();
  await callOf(page, bensPage);
  // The fake microphone beeps.
  await page.getByTestId("call-microphone").click();
  await share(page);
  const sound = screenOf(bensPage, annasId).getByTestId("call-screen-sound");
  await expect(sound).toHaveAttribute("data-on", "true", MEDIA);
  await expect.poll(() => loudness(bensPage), MEDIA).toBeGreaterThan(0.1);
  await sound.click();
  await expect(sound).toHaveAttribute("data-on", "false");
  await expect.poll(() => loudness(bensPage)).toBeLessThan(0.01);
  await sound.click();
  await expect.poll(() => loudness(bensPage)).toBeGreaterThan(0.1);
  // Whoever shows it hears it anyway, and has no button for it.
  await expect(screenOf(page, annasId)).toBeVisible();
  await expect(screenOf(page, annasId).getByTestId("call-screen-sound")).toHaveCount(0);
});

test("the sound of a screen ends with its picture", async ({ page, newSession }) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(page, "Anna", { sound: true });
  await page.reload();
  await callOf(page, bensPage);
  // The fake microphone beeps.
  await page.getByTestId("call-microphone").click();
  await share(page);
  await expect.poll(() => loudness(bensPage), MEDIA).toBeGreaterThan(0.1);
  expect(await soundsOn(bensPage)).toBe(2);
  await picker.stop("picture");
  await expect(screensOn(bensPage)).toHaveCount(0, MEDIA);
  // Only the microphone is left, which is off.
  await expect.poll(() => soundsOn(bensPage), MEDIA).toBe(1);
  expect(await loudness(bensPage)).toBeLessThan(0.01);
});

test("the sound of a screen ends with its picture, even if that has not got out again after an outage", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(bensPage, "Ben", { sound: true });
  const connection = await callConnection(bensPage, guard);
  guard.allowConsole(RESENT_NOT);
  await bensPage.reload();
  await callOf(page, bensPage);
  await share(bensPage);
  await expect.poll(() => soundsOn(page), MEDIA).toBe(2);

  await sendsNoPicture(bensPage);
  const back = bensPage.waitForEvent("console", { predicate: (message) => BACK.test(message.text()), ...MEDIA });
  await connection.cut({ media: true });
  connection.restore();
  await back;
  // The sound arrives without a picture.
  await expect(screensOn(page)).toHaveCount(0, MEDIA);
  await expect.poll(() => soundsOn(page), MEDIA).toBe(2);
  await picker.stop("picture");
  await expect.poll(() => soundsOn(page), { timeout: 2 * LOST }).toBe(1);
  await expect(bensPage.getByTestId("toast-call-screen_lost")).toHaveCount(0);
});

test("a screen chosen after the person has left the call goes off at once, and a cancelled choice says nothing", async ({
  page,
  newSession,
  guard,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(bensPage, "Ben");
  await watchDevices(bensPage);
  await bensPage.reload();
  await callOf(page, bensPage);
  await picker.hold();
  await bensPage.getByTestId("call-screen").click();
  await expect.poll(picker.asked).toBe(1);
  await picker.answer("cancel");
  // The button asks again.
  await expect
    .poll(async () => {
      await bensPage.getByTestId("call-screen").click();
      return picker.asked();
    })
    .toBe(2);
  await expect(bensPage.getByTestId("toast-call-screen")).toHaveCount(0);

  allowAbruptLeave(guard);
  await bensPage.getByTestId("call-leave").click();
  await expect(bensPage.getByTestId("call-bar")).toBeVisible();
  await picker.answer("screen");
  await expect.poll(() => usedDevices(bensPage)).toEqual([]);
  await expectLive(page);
  await expect(page.getByTestId("call-screen-share")).toHaveCount(0);
});
