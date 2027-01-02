import type { Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility.ts";
import { signOut } from "./support/app.ts";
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
  tileOf,
} from "./support/calls.ts";
import {
  conversationLink,
  expectConversation,
  messageAt,
  openDirect,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { deliver, desktopOf, inDesktopApp } from "./support/desktop.ts";
import { holdDevices, usedDevices, watchDevices } from "./support/devices.ts";
import { expect, test } from "./support/fixtures.ts";

// Sharing the screen without a call (docs/specification.md 3.29); what Chromium hands out as one is drawn.
test.use({ launchOptions: FAKE_DEVICES });

const CALLS_PATH = /\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/calls(\/|$)/;

// After this long without a screen, microphone or camera everybody leaves (CALL_QUIET_MS, apps/web/src/constants/chat.ts).
const QUIET = { timeout: 60_000 };

/** The calls the page asks the server for from now on, and the tokens for them. */
function askedForCalls(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && CALLS_PATH.test(pathname)) {
      asked.push(pathname);
    }
  });
  return asked;
}

test("a screen is shared in a direct message without a call: it rings for nobody, and is watched without a microphone", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { space, anna, bensPage } = await spaceWithTwo(page, newSession);
  const [annasId, bensId] = [await ownMemberId(page, space), await ownMemberId(bensPage, space)];
  const direct = await openDirect(page, space, [bensId]);
  await fakePicker(page, "Anna");
  await watchDevices(page);
  await watchDevices(bensPage);
  await bensPage.reload();
  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await expectConversation(bensPage, "allgemein");

  await page.getByTestId("call-share").click();
  await expectLive(page);
  await expect(screenOf(page, annasId)).toBeVisible(MEDIA);
  await expect(page.getByTestId("call-microphone")).toHaveAttribute("data-on", "false");
  expect(await usedDevices(page)).toEqual(["video"]);
  // Whoever shares has the buttons of the call instead of those in the header.
  await expect(page.getByTestId("call-share")).toHaveCount(0);

  // Ben reads elsewhere. What Anna writes afterwards reaches him after the call did; it has not rung.
  await postMessages(page, direct, ["Schau mal"]);
  await expect(conversationLink(bensPage, anna.name)).toHaveAttribute("data-unread", "2");
  await expect(bensPage.getByTestId("toast-call-ringing")).toHaveCount(0);

  await conversationLink(bensPage, anna.name).click();
  const bar = bensPage.getByTestId("call-bar");
  await expect(bar).toContainText("Geteilter Bildschirm · 1 Person");
  await expect(bensPage.getByTestId("call-entry")).toContainText("teilt den Bildschirm");
  await expect(bensPage.getByTestId("call-entry-join")).toHaveText("Ansehen");
  await expect(bensPage.getByTestId("call-start")).toHaveAttribute("aria-label", "Geteilten Bildschirm ansehen");
  await expect(bensPage.getByTestId("toast-call-ringing")).toHaveCount(0);
  await expectAccessible(bensPage, '[data-testid="call-bar"]');
  await expect(bensPage.getByTestId("call-join")).toHaveText("Ansehen");
  await bensPage.getByTestId("call-join").click();
  await expectLive(bensPage);
  await expect(screenOf(bensPage, annasId)).toHaveAttribute("data-size", "large", MEDIA);
  await expect(bensPage.getByTestId("call-microphone")).toHaveAttribute("data-on", "false");
  expect(await usedDevices(bensPage)).toEqual([]);

  // Ben has something to say, and Anna hears him.
  await bensPage.getByTestId("call-microphone").click();
  await expect(tileOf(page, bensId)).toHaveAttribute("data-microphone", "true", MEDIA);
  await expect.poll(() => loudness(page), MEDIA).toBeGreaterThan(0.1);
});

test("a cancelled choice leaves no call, and a call that cannot be started leaves no screen on", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowConsole(/net::ERR_INTERNET_DISCONNECTED/);
  const { main, bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(page, "Anna");
  await watchDevices(page);
  await page.reload();
  await expect(page.getByTestId("call-share")).toBeVisible();
  const asked = askedForCalls(page);
  await picker.hold();
  await page.getByTestId("call-share").click();
  await expect.poll(picker.asked).toBe(1);
  // While the browser asks, a second click asks nothing more.
  await page.getByTestId("call-share").click();
  expect(await picker.asked()).toBe(1);
  await picker.answer("cancel");

  // The button works again: the choice is made this time, but the network is gone.
  await page.context().setOffline(true);
  await expect
    .poll(async () => {
      await page.getByTestId("call-share").click();
      return picker.asked();
    })
    .toBe(2);
  expect(asked).toEqual([]);
  await expect(page.getByTestId("toast-call-screen")).toHaveCount(0);
  await picker.answer("screen");
  await expect(page.getByText("Der Bildschirm wurde nicht geteilt")).toBeVisible();
  expect(asked).toHaveLength(1);
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await expect(page.getByTestId("call-stage")).toHaveCount(0);

  // Nothing goes out once the network is back.
  await page.context().setOffline(false);
  await postMessages(bensPage, main, ["Bist du da?"]);
  for (const own of [page, bensPage]) {
    await expect(messageAt(own, 1)).toContainText("Bist du da?");
    await expect(own.getByTestId("call-entry")).toHaveCount(0);
    await expect(own.getByTestId("call-bar")).toHaveCount(0);
  }
  expect(asked).toHaveLength(1);
});

test("a screen chosen after signing out is sent to nobody", async ({ page, newSession, guard }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const picker = await fakePicker(page, "Anna");
  await watchDevices(page);
  await page.reload();
  await expect(page.getByTestId("call-share")).toBeVisible();
  const asked = askedForCalls(page);
  await picker.hold();
  await page.getByTestId("call-share").click();
  await expect.poll(picker.asked).toBe(1);
  guard.allowSignedOut();
  await signOut(page);
  await picker.answer("screen");
  await expect.poll(() => usedDevices(page)).toEqual([]);
  expect(asked).toEqual([]);
  await expect(bensPage.getByTestId("call-share")).toBeVisible();
  await expect(bensPage.getByTestId("call-entry")).toHaveCount(0);
});

test("the desktop app shares the screen where it names it, without a call and in one, until its window is closed", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const [annasId, bensId] = [await ownMemberId(page, space), await ownMemberId(bensPage, space)];
  const direct = await openDirect(page, space, [bensId]);
  // In the app, the system offers the choice, each time.
  const picker = await fakePicker(page, "Anna");
  await watchDevices(page);
  await inDesktopApp(page, { media: "no", screen: true });
  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await bensPage.goto(`/s/${space.slug}/c/${direct.id}`);

  await page.getByTestId("call-share").click();
  await expectLive(page);
  await bensPage.getByTestId("call-join").click();
  await expect(screenOf(bensPage, annasId)).toHaveAttribute("data-size", "large", MEDIA);
  // The app's question is for microphone and camera alone.
  expect((await desktopOf(page)).mediaAsked).toBe(0);
  expect(await usedDevices(page)).toEqual(["video"]);

  // Anna stops it in the system, and shows it again from the call.
  await picker.stop();
  await expect(screenOf(bensPage, annasId)).toHaveCount(0, MEDIA);
  await expect(page.getByTestId("call-screen")).toHaveAttribute("data-on", "false");
  await page.getByTestId("call-screen").click();
  await expect(screenOf(bensPage, annasId)).toBeVisible(MEDIA);
  expect(await picker.asked()).toBe(2);

  // The page of a closed window goes on: it shows the screen no longer and leaves.
  allowAbruptLeave(guard);
  await deliver(page, { type: "closed" });
  await expect(page.getByTestId("call-stage")).toHaveCount(0);
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await expect(screenOf(bensPage, annasId)).toHaveCount(0, MEDIA);
  await expect(tileOf(bensPage, annasId)).toHaveCount(0, MEDIA);

  // A screen chosen only after the window was closed is sent to nobody.
  const asked = askedForCalls(page);
  await picker.hold();
  await page.getByTestId("call-share").click();
  await expect.poll(picker.asked).toBe(3);
  await deliver(page, { type: "closed" });
  await picker.answer("screen");
  await expect.poll(() => usedDevices(page)).toEqual([]);
  await expect(page.getByTestId("call-stage")).toHaveCount(0);
  expect(asked).toEqual([]);

  // Closed again while the system asks: with the window back, the button asks anew, and that the system withdraws the
  // choice from before is no failure.
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="toast-call-screen"]') !== null) {
        document.body.dataset.saidFailure = "yes";
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByTestId("call-share").click();
  await expect.poll(picker.asked).toBe(4);
  await deliver(page, { type: "closed" });
  await page.getByTestId("call-share").click();
  await expect.poll(picker.asked).toBe(5);
  await picker.answer("screen");
  await expectLive(page);
  await expect(page.locator("body")).not.toHaveAttribute("data-said-failure");
});

test("whoever shares while a call runs comes into it without a microphone, and as a third one watches", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { anna, ben, bensPage, cleosPage, annasId, bensId, cleosId } = await spaceWithThree(page, newSession);
  await fakePicker(bensPage, "Ben");
  await fakePicker(cleosPage, "Cleo");
  await watchDevices(cleosPage);
  await Promise.all([bensPage.reload(), cleosPage.reload()]);
  await callOf(page);
  await page.getByTestId("call-screen").click();
  await expect(screenOf(page, annasId)).toBeVisible(MEDIA);

  // It stays the call Anna began.
  await expect(bensPage.getByTestId("call-bar")).toContainText("Anruf läuft");
  await bensPage.getByTestId("call-share").click();
  await expect(screenOf(page, bensId)).toBeVisible(MEDIA);
  await expect(tileOf(page, bensId)).toHaveAttribute("data-microphone", "false");
  await expect(screenOf(bensPage, annasId)).toHaveAttribute("data-size", "large", MEDIA);

  await cleosPage.getByTestId("call-share").click();
  const refusal = cleosPage.getByTestId("toast-call-screen_taken");
  await expect(refusal).toContainText(anna.name, MEDIA);
  await expect(refusal).toContainText(ben.name);
  await expect(screensOn(cleosPage, "large")).toHaveCount(2, MEDIA);
  await expect(cleosPage.getByTestId("call-screen")).toHaveAttribute("data-on", "false");
  await expect.poll(() => usedDevices(cleosPage)).toEqual([]);
  await expect(tileOf(page, cleosId)).toBeVisible(MEDIA);
  await expect(page.getByTestId("call-entry")).toHaveCount(1);
});

test("a call that began with a screen ends by itself once nobody shares or speaks", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { anna, space, main, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await fakePicker(page, "Anna");
  await page.reload();
  // Ben has left a call without answering his browser's question for the microphone: it holds up no later call.
  const devices = await holdDevices(bensPage);
  await bensPage.goto(`/s/${space.slug}/c/${direct.id}`);
  await devices.hold();
  await bensPage.getByTestId("call-start").click();
  await expectLive(bensPage);
  await bensPage.getByTestId("call-leave").click();
  await conversationLink(bensPage, main.name).click();
  await expectConversation(bensPage, main.name);

  await page.getByTestId("call-share").click();
  await expectLive(page);
  await expect(bensPage.getByTestId("message-announcer")).toHaveText(`${anna.name}: Geteilter Bildschirm`);
  await bensPage.getByTestId("call-join").click();
  await expect(screensOn(bensPage)).toHaveCount(1, MEDIA);

  allowAbruptLeave(guard);
  await page.getByTestId("call-screen").click();
  await expect(screensOn(bensPage)).toHaveCount(0, MEDIA);
  // At the same time: a notice goes by itself.
  await Promise.all([page, bensPage].map((own) => expect(own.getByTestId("toast-call-end-quiet")).toBeVisible(QUIET)));
  for (const own of [page, bensPage]) {
    await expect(own.getByTestId("call-stage")).toHaveCount(0);
  }
  // The media server reports the end of the room 20 seconds after the last departure (3.29).
  const entry = bensPage.getByTestId("call-entry");
  await expect(entry).toHaveAttribute("data-running", "false", QUIET);
  await expect(entry).toContainText("Bildschirm geteilt, ");
  await expect(entry).toContainText("2 Personen");
});

test("whoever is offline for a while, or is being asked for the microphone, stays when a shared screen ends", async ({
  page,
  newSession,
  guard,
}) => {
  test.slow();
  const { bensPage, cleosPage, annasId } = await spaceWithThree(page, newSession);
  await fakePicker(page, "Anna");
  const devices = await holdDevices(page);
  const connection = await callConnection(bensPage, guard);
  await Promise.all([page.reload(), bensPage.reload()]);
  await page.getByTestId("call-share").click();
  await expectLive(page);
  for (const own of [bensPage, cleosPage]) {
    await own.getByTestId("call-join").click();
    await expect(screenOf(own, annasId)).toBeVisible(MEDIA);
  }

  allowAbruptLeave(guard);
  await page.getByTestId("call-screen").click();
  await expect(screensOn(bensPage)).toHaveCount(0, MEDIA);
  await connection.cut();
  await devices.hold();
  // The second click gives up long before the person has answered.
  await page.getByTestId("call-microphone").click();
  await page.getByTestId("call-microphone").click();
  // For Cleo, who only watches, the time is up.
  await expect(cleosPage.getByTestId("toast-call-end-quiet")).toBeVisible(QUIET);

  await devices.answer();
  await expect(page.getByTestId("call-microphone")).toHaveAttribute("data-on", "true", MEDIA);
  connection.restore();
  await expect(tileOf(bensPage, annasId)).toHaveAttribute("data-microphone", "true", MEDIA);
});

test("while the media server has not answered yet, nobody shows in the call", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await fakePicker(page, "Anna");
  let answer = () => {};
  const reached = new Promise<void>((resolve) => {
    void bensPage.routeWebSocket(/\/rtc\b/, (socket) => {
      answer = () => void socket.connectToServer();
      resolve();
    });
  });
  await Promise.all([page.reload(), bensPage.reload()]);
  await page.getByTestId("call-share").click();
  await bensPage.getByTestId("call-join").click();
  await reached;
  await expect(bensPage.getByTestId("call-stage")).toHaveAttribute("data-status", "joining");
  await expect(bensPage.getByTestId("call-tile")).toHaveCount(0);
  answer();
  await expectLive(bensPage);
  await expect(bensPage.getByTestId("call-tile")).toHaveCount(2, MEDIA);
});
