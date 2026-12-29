import type { Locator, Page } from "@playwright/test";
import {
  cancelAlert,
  confirmAlert,
  controlEvents,
  conversationUrl,
  openSpaceMenu,
  openView,
  signOut,
} from "./support/app.ts";
import { expectFloatingBars, expectStrips } from "./support/bars.ts";
import {
  addToChannel,
  conversationLink,
  createChannel,
  expectConversation,
  openChannelInfo,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  removeFromChannel,
  spaceWithTwo,
} from "./support/chat.ts";
import { desktopOf, inDesktopApp } from "./support/desktop.ts";
import { usedDevices, watchDevices } from "./support/devices.ts";
import { expect, test } from "./support/fixtures.ts";
import type { PageGuard } from "./support/guard.ts";
import { fakeBrowser } from "./support/notifications.ts";
import { expectNotice, pauseFor, resume } from "./support/quiet.ts";
import { unique } from "./support/unique.ts";

// The calls need the media server of the installation (docs/specification.md 3.29, 5.15). Chromium hands out its fake
// microphone, camera and screen without asking.
test.use({
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--auto-select-desktop-capture-source=Entire screen",
      "--autoplay-policy=no-user-gesture-required",
    ],
  },
});

const CONVERSATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+$/;
const READ_STATE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/read-state$/;
const MESSAGES_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages$/;
// The media server needs a moment for the connection; on a busy machine more than the default of five seconds.
const MEDIA = { timeout: 30_000 };

function tileOf(page: Page, memberId: string): Locator {
  return page.locator(`[data-testid="call-tile"][data-member-id="${memberId}"]`);
}

async function expectLive(page: Page): Promise<void> {
  await expect(page.getByTestId("call-stage")).toHaveAttribute("data-status", "live", MEDIA);
}

/** Whoever goes while the other side still sends or receives: livekit-client logs what it can no longer deliver. */
function allowAbruptLeave(guard: PageGuard): void {
  // A track still on its way reaches the other person after its sender is out; livekit-client drops it.
  guard.allowConsole(/^Tried to add a track for a participant, that's not present\./);
  // The media server closes the data channels before the client has handled the leave.
  guard.allowConsole(/^DataChannel error on \w+: User-Initiated Abort/);
  guard.allowConsole(/^publisher data channel '\w+' closed unexpectedly/);
}

test("two people talk in a channel, one shares the screen, and the call ends with the last one", async ({
  page,
  newSession,
}) => {
  // The media server reports the end of the room 20 seconds after the last departure (3.29).
  test.slow();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);
  const bensId = await ownMemberId(bensPage, space);

  // Anna starts the call from the header; nobody else is in it yet.
  await expect(page.getByTestId("call-start")).toHaveAttribute("data-running", "false");
  await page.getByTestId("call-start").click();
  await expectLive(page);
  await expect(page.getByTestId("call-tile")).toHaveCount(1);
  await expect(tileOf(page, annasId)).toHaveAttribute("data-microphone", "true");

  // Ben sees the bar above the history and the entry in it, and joins.
  await expect(bensPage.getByTestId("call-bar")).toBeVisible();
  await expect(bensPage.getByTestId("call-entry")).toHaveAttribute("data-running", "true");
  await bensPage.getByTestId("call-join").click();
  await expectLive(bensPage);
  await expect(bensPage.getByTestId("call-bar")).toHaveCount(0);
  await expect(page.getByTestId("call-tile")).toHaveCount(2, MEDIA);
  await expect(bensPage.getByTestId("call-tile")).toHaveCount(2, MEDIA);
  // The entry in the history shows who is in the call now.
  for (const p of [page, bensPage]) {
    const people = p.getByTestId("call-entry").getByTestId("call-people").locator("li");
    await expect(people).toHaveCount(2, MEDIA);
    await expect(people.and(p.locator(`[data-member-id="${bensId}"]`))).toHaveCount(1);
  }

  // Camera and microphone reach the other side.
  await page.getByTestId("call-camera").click();
  await expect(tileOf(bensPage, annasId)).toHaveAttribute("data-camera", "true", MEDIA);
  await bensPage.getByTestId("call-microphone").click();
  await expect(tileOf(page, bensId)).toHaveAttribute("data-microphone", "false", MEDIA);
  await page.getByTestId("call-devices").click();
  await expect(page.getByTestId("call-devices-content")).toBeVisible();
  await page.keyboard.press("Escape");

  // Anna shares her screen. Only one person shares at a time.
  await page.getByTestId("call-screen").click();
  await expect(bensPage.getByTestId("call-screen-share")).toBeVisible(MEDIA);
  await bensPage.getByTestId("call-screen").click();
  await expect(bensPage.getByTestId("toast-call-screen_taken")).toBeVisible();
  await page.getByTestId("call-screen").click();
  await expect(bensPage.getByTestId("call-screen-share")).toHaveCount(0, MEDIA);

  // Elsewhere in the app the call goes along as a dock; the shortcut switches the microphone there too.
  await openView(bensPage, "members");
  await expect(bensPage.getByTestId("call-dock")).toHaveAttribute("data-status", "live");
  await bensPage.keyboard.press("ControlOrMeta+Shift+Space");
  await expect(tileOf(page, bensId)).toHaveAttribute("data-microphone", "true", MEDIA);
  await bensPage.getByTestId("call-dock-open").click();
  await expectConversation(bensPage, main.name);
  await expectLive(bensPage);

  // Ben leaves; the call runs on with Anna. When she leaves too, it ends for both.
  await bensPage.getByTestId("call-leave").click();
  await expect(bensPage.getByTestId("call-bar")).toBeVisible();
  await expect(page.getByTestId("call-tile")).toHaveCount(1, MEDIA);
  await page.getByTestId("call-leave").click();
  await expect(page.getByTestId("call-stage")).toHaveCount(0);
  await expect(page.getByTestId("call-entry")).toHaveAttribute("data-running", "false", MEDIA);
  await expect(bensPage.getByTestId("call-entry")).toHaveAttribute("data-running", "false");
  await expect(bensPage.getByTestId("call-bar")).toHaveCount(0);
  await expect(page.getByTestId("call-entry")).toContainText("2 Personen");
});

test("the dialog of a channel starts and joins its call, and makes room for it once its input is settled", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { bensPage } = await spaceWithTwo(page, newSession);
  const dialog = page.getByTestId("channel-dialog");
  await openChannelInfo(page);
  await page.getByTestId("channel-settings-topic").fill("Noch nicht gespeichert");
  const start = dialog.getByTestId("call-start");
  await start.click();
  await cancelAlert(page);
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("call-stage")).toHaveCount(0);
  await start.click();
  await confirmAlert(page);
  await expect(dialog).toBeHidden();
  await expectLive(page);

  // Ben joins the one that runs; without input it asks nothing.
  await openChannelInfo(bensPage);
  const join = bensPage.getByTestId("channel-dialog").getByTestId("call-start");
  await expect(join).toHaveAttribute("data-running", "true");
  await join.click();
  await expect(bensPage.getByTestId("channel-dialog")).toBeHidden();
  await expectLive(bensPage);
  await expect(page.getByTestId("call-tile")).toHaveCount(2, MEDIA);
  // Whoever is in it is offered no other, there as in the header.
  await openChannelInfo(bensPage);
  await expect(bensPage.getByTestId("channel-quick-buttons").getByTestId("notification-level")).toBeVisible();
  await expect(join).toHaveCount(0);
});

test("elsewhere in the app a call stands in a bar like the others, also with all of them at once", async ({
  page,
  newSession,
}) => {
  await fakeBrowser(page, { access: "default" });
  const line = await controlEvents(page);
  await spaceWithTwo(page, newSession);
  await page.getByTestId("call-start").click();
  await expectLive(page);
  await openView(page, "members");
  const members = page.getByTestId("members");
  await expectFloatingBars(page, ["notification-prompt", "call-dock"], members);
  await line.cut();
  await expectFloatingBars(page, ["connection-banner", "notification-prompt", "call-dock"], members);
  // The same in a Space with colors of one's own.
  await openSpaceMenu(page);
  await page.getByTestId("space-colors-link").click();
  const plum = page.locator('[data-testid="space-colors-tile"][data-preset="plum"]');
  await plum.click();
  await expect(plum).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expectFloatingBars(page, ["connection-banner", "notification-prompt", "call-dock"], members);
  await expectStrips(page, ["connection-banner", "notification-prompt", "call-dock"]);
  await page.getByTestId("call-leave").click();
  await expect(page.getByTestId("call-dock")).toHaveCount(0);
});

test("a call in a direct message rings for the other person, who joins from there", async ({ page, newSession }) => {
  // The media server reports the end of the room 20 seconds after the last departure (3.29).
  test.slow();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const direct = await openDirect(page, space, [bensId]);
  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await expect(page.getByTestId("conversation")).toBeVisible();

  // Ben looks elsewhere in the Space.
  await openView(bensPage, "members");
  await page.getByTestId("call-start").click();
  await expectLive(page);
  const ringing = bensPage.getByTestId("toast-call-ringing");
  await expect(ringing).toBeVisible();
  // "Join" opens the direct message and joins the call there.
  await ringing.getByRole("button", { name: "Beitreten" }).click();
  await expect(bensPage).toHaveURL(conversationUrl(space.slug, direct.id));
  await expectLive(bensPage);
  await expect(ringing).toHaveCount(0);
  await expect(page.getByTestId("call-tile")).toHaveCount(2, MEDIA);

  await bensPage.getByTestId("call-leave").click();
  await page.getByTestId("call-leave").click();
  await expect(page.getByTestId("call-entry")).toHaveAttribute("data-running", "false", MEDIA);
});

test("a call does not ring during a pause, nor once the pause is over", async ({ page, newSession }) => {
  test.slow();
  const { anna, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const direct = await openDirect(page, space, [bensId]);
  await openView(bensPage, "members");
  await pauseFor(bensPage, "thirty_minutes");
  await expectNotice(bensPage, "paused");

  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await page.getByTestId("call-start").click();
  await expectLive(page);
  // What Anna writes after the call began reaches Ben after the call did; it has not rung.
  await postMessages(page, direct, ["Hörst du mich?"]);
  await expect(conversationLink(bensPage, anna.name)).not.toHaveAttribute("data-unread", "0");
  const ringing = bensPage.getByTestId("toast-call-ringing");
  await expect(ringing).toHaveCount(0);
  await resume(bensPage);
  await expectNotice(bensPage, null);
  await expect(ringing).toHaveCount(0);
  await page.getByTestId("call-leave").click();
});

test("a call after a pause rings also in a tab that hears late of its end", async ({ page, newSession }) => {
  test.slow();
  const { anna, space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openView(bensPage, "members");
  await pauseFor(bensPage, "thirty_minutes");
  await expectNotice(bensPage, "paused");
  // From now on the tab waits for the account.
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await bensPage.route(
    (url) => url.pathname === "/api/v1/account",
    async (route) => {
      await held;
      await route.continue();
    },
  );
  const other = await bensPage.context().newPage();
  await other.goto(`/s/${space.slug}`);
  await resume(other);
  await expectNotice(other, null);

  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await page.getByTestId("call-start").click();
  await expectLive(page);
  await postMessages(page, direct, ["Hörst du mich?"]);
  await expect(conversationLink(bensPage, anna.name)).not.toHaveAttribute("data-unread", "0");
  const ringing = bensPage.getByTestId("toast-call-ringing");
  await expect(ringing).toHaveCount(0);
  answer();
  await expect(ringing).toBeVisible();
  await page.getByTestId("call-leave").click();
});

test("the desktop app offers no calls: its notification and the entry lead to no call, and nothing rings", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);
  const bensId = await ownMemberId(bensPage, space);
  const direct = await openDirect(page, space, [bensId]);
  // Ben's page runs in the desktop app (3.16), which has no access to microphone, camera and screen yet (3.29).
  await inDesktopApp(bensPage);
  await bensPage.reload();
  await openView(bensPage, "members");

  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await page.getByTestId("call-start").click();
  await expectLive(page);
  // The app shows the call's notification as a message's, without "Join" (3.14).
  await expect
    .poll(async () => (await desktopOf(bensPage)).shown.map(({ conversationId, body }) => ({ conversationId, body })))
    .toContainEqual({ conversationId: direct.id, body: "Ruft an …" });

  // Where a browser would ring and offer "Join", the app shows the entry with Anna in it and no way in.
  await bensPage.goto(`/s/${space.slug}/c/${direct.id}`);
  const entry = bensPage.getByTestId("call-entry");
  await expect(entry).toHaveAttribute("data-running", "true");
  await expect(entry.locator(`[data-member-id="${annasId}"]`)).toBeVisible(MEDIA);
  await expect(bensPage.getByTestId("call-entry-join")).toHaveCount(0);
  await expect(bensPage.getByTestId("call-bar")).toHaveCount(0);
  await expect(bensPage.getByTestId("call-start")).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-call-ringing")).toHaveCount(0);
  await page.getByTestId("call-leave").click();
});

test("whoever loses the channel loses the call in it", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const channel = await createChannel(page, space, `anruf-${unique()}`, { private: true });
  await addToChannel(page, channel, bensId);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await page.getByTestId("call-start").click();
  await expectLive(page);
  await bensPage.getByTestId("call-join").click();
  await expectLive(bensPage);
  await expect(page.getByTestId("call-tile")).toHaveCount(2, MEDIA);

  // Ben's open view asks for the channel and learns that it is gone for him.
  guard.allowStatus(404, CONVERSATION_PATH);
  guard.allowStatus(404, READ_STATE_PATH);
  guard.allowStatus(404, MESSAGES_PATH);
  allowAbruptLeave(guard);
  await removeFromChannel(page, channel, bensId);
  await expect(bensPage.getByTestId("toast-call-end-removed")).toBeVisible(MEDIA);
  await expect(bensPage.getByTestId("call-stage")).toHaveCount(0);
  await expect(bensPage.getByTestId("call-dock")).toHaveCount(0);
  await expect(page.getByTestId("call-tile")).toHaveCount(1, MEDIA);
});

for (const { where, inSecondTab } of [
  { where: "in the tab of the call", inSecondTab: false },
  { where: "in a second tab", inSecondTab: true },
]) {
  test(`signing out ${where} ends the call for the person who signs out`, async ({ page, newSession, guard }) => {
    const { bensPage } = await spaceWithTwo(page, newSession);
    await watchDevices(bensPage);
    await bensPage.reload();
    await page.getByTestId("call-start").click();
    await expectLive(page);
    await bensPage.getByTestId("call-join").click();
    await expectLive(bensPage);
    await bensPage.getByTestId("call-camera").click();
    await expect(page.getByTestId("call-tile")).toHaveCount(2, MEDIA);
    await expect.poll(() => usedDevices(bensPage), MEDIA).toEqual(["audio", "video"]);
    // Ben hears Anna.
    await expect(bensPage.locator("[data-call-audio]")).toHaveCount(1, MEDIA);

    allowAbruptLeave(guard);
    guard.allowSignedOut();
    if (inSecondTab) {
      const secondTab = await bensPage.context().newPage();
      await secondTab.goto("/");
      await signOut(secondTab);
      await expect(bensPage.getByTestId("signed-out")).toBeVisible();
    } else {
      await signOut(bensPage);
    }
    // Without closing the tab: it uses no device and plays nothing, and Anna is alone in the call.
    await expect.poll(() => usedDevices(bensPage)).toEqual([]);
    await expect(bensPage.locator("[data-call-audio]")).toHaveCount(0);
    await expect(page.getByTestId("call-tile")).toHaveCount(1, MEDIA);
    await expectLive(page);
  });
}

test("signing out while a call is being joined joins nothing", async ({ page, newSession, guard }) => {
  guard.allowSignedOut();
  const { bensPage } = await spaceWithTwo(page, newSession);
  await watchDevices(bensPage);
  await bensPage.reload();
  await page.getByTestId("call-start").click();
  await expectLive(page);

  // The server has handed out the token, which reaches Ben's page only after he has signed out.
  let handOver = () => {};
  const signedOut = new Promise<void>((resolve) => {
    handOver = resolve;
  });
  let handedOver = false;
  // Only the paths: the address of a connection to the media server carries the token.
  const connections: string[] = [];
  bensPage.on("websocket", (socket) => connections.push(new URL(socket.url()).pathname));
  await bensPage.route(/\/calls\/[^/]+\/tokens$/, async (route) => {
    const response = await route.fetch();
    await signedOut;
    await route.fulfill({ response });
    handedOver = true;
  });
  await bensPage.getByTestId("call-join").click();
  await expect(bensPage.getByTestId("call-stage")).toHaveAttribute("data-status", "joining");
  await signOut(bensPage);
  handOver();
  await expect.poll(() => handedOver).toBe(true);

  // Time enough to join, had the page gone on with it: it does not connect to the media server and asks for no device,
  // and Anna stays alone.
  await bensPage.waitForTimeout(3_000);
  expect(connections.filter((path) => path.startsWith("/rtc"))).toEqual([]);
  await expect(page.getByTestId("call-tile")).toHaveCount(1);
  expect(await usedDevices(bensPage)).toEqual([]);
});
