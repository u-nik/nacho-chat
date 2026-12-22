import type { Locator, Page } from "@playwright/test";
import { conversationUrl, openView } from "./support/app.ts";
import {
  addToChannel,
  createChannel,
  expectConversation,
  openConversation,
  openDirect,
  ownMemberId,
  removeFromChannel,
  spaceWithTwo,
} from "./support/chat.ts";
import { desktopOf, inDesktopApp } from "./support/desktop.ts";
import { expect, test } from "./support/fixtures.ts";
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
  // A track of Ben's still on its way reaches Anna after he is out; livekit-client drops it with a console error.
  guard.allowConsole(/^Tried to add a track for a participant, that's not present\./);
  // The media server closes Ben's data channels before his client has handled the leave; livekit-client logs errors.
  guard.allowConsole(/^DataChannel error on \w+: User-Initiated Abort/);
  guard.allowConsole(/^publisher data channel '\w+' closed unexpectedly/);
  await removeFromChannel(page, channel, bensId);
  await expect(bensPage.getByTestId("toast-call-end-removed")).toBeVisible(MEDIA);
  await expect(bensPage.getByTestId("call-stage")).toHaveCount(0);
  await expect(bensPage.getByTestId("call-dock")).toHaveCount(0);
  await expect(page.getByTestId("call-tile")).toHaveCount(1, MEDIA);
});
