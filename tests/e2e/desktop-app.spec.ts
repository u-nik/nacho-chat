import { expectShell, openProfile, signOut, signUp } from "./support/app.ts";
import { expectConversation, ownMemberId, postMessages, spaceWithTwo } from "./support/chat.ts";
import { deliver, deliverAtStart, desktopOf, inDesktopApp, setWatching } from "./support/desktop.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// The page of an installation inside the desktop app (docs/specification.md 3.16, 5.12): it hands notifications and the
// number on the icon to the app instead of the service worker and follows the app's requests. The app's bridge is the
// real one (apps/desktop/src-tauri/src/bridge.js); the test answers in place of the app (support/desktop.ts).

// The request for what a notification shows of a message.
const TEXT_PATH = /\/api\/v1\/spaces\/[^/]+\/notifications\/[^/]+$/;

test("in the app the page registers no service worker and no push, and the profile explains the app's notifications", async ({
  page,
}) => {
  await inDesktopApp(page);
  const person = newPerson();
  await signUp(page, person);
  await expectShell(page, person);
  expect(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((found) => found.length))).toBe(0);
  const app = await desktopOf(page);
  expect(app.registrations).toBe(0);
  expect(app.subscriptions).toBe(0);
  // The app shows notifications without the browser's permission: nothing asks for it.
  await expect(page.getByTestId("notification-prompt")).toHaveCount(0);

  await openProfile(page);
  await expect(page.getByTestId("profile-device-notifications")).toContainText("Diese App");
  await expect(page.getByTestId("desktop-notifications")).toContainText("Ton abspielen");
  await expect(page.getByTestId("device-notifications")).toHaveCount(0);
});

test("the app shows what concerns the person with the server's text, and the page plays the sound only when it was shown", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await inDesktopApp(bensPage);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await openProfile(bensPage);

  const [, mention] = await postMessages(page, main, ["nur so", `<@${bensId}> schau mal`]);
  await expect.poll(async () => (await desktopOf(bensPage)).shown).toEqual([
    {
      title: `${anna.name} in #${main.name} (${space.name})`,
      body: `@${ben.name} schau mal`,
      spaceId: main.spaceId,
      conversationId: main.id,
      messageId: mention?.id,
    },
  ]);
  expect((await desktopOf(bensPage)).played, "the sound is off").toBe(0);

  await bensPage.getByTestId("profile-notify-sound").click();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("profile-unsaved")).toHaveCount(0);
  // While Ben sits in front of the app's window, it shows nothing, and nothing sounds.
  await setWatching(bensPage, true);
  await postMessages(page, main, [`<@${bensId}> leise`]);
  await expect.poll(async () => (await desktopOf(bensPage)).asked).toBe(2);
  expect((await desktopOf(bensPage)).played).toBe(0);

  await setWatching(bensPage, false);
  await postMessages(page, main, [`<@${bensId}> laut`]);
  await expect.poll(async () => (await desktopOf(bensPage)).shown).toHaveLength(2);
  await expect.poll(async () => (await desktopOf(bensPage)).played).toBe(1);
});

test("the app shows nothing with the switch off, of a message that is gone, or once the session has ended", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await inDesktopApp(bensPage);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await openProfile(bensPage);

  // Without the switch the page does not even ask for the text.
  await bensPage.getByTestId("profile-notify-browser").click();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("profile-unsaved")).toHaveCount(0);
  const texts: string[] = [];
  bensPage.on("request", (request) => {
    if (TEXT_PATH.test(new URL(request.url()).pathname)) {
      texts.push(request.url());
    }
  });
  const badges = (await desktopOf(bensPage)).badges.length;
  await postMessages(page, main, [`<@${bensId}> ohne Schalter`]);
  // The number on the icon says that the page heard of it; the switch it asks the server for in the same moment.
  await expect.poll(async () => (await desktopOf(bensPage)).badges.length).toBeGreaterThan(badges);
  await bensPage.waitForTimeout(500);
  expect((await desktopOf(bensPage)).asked).toBe(0);
  await bensPage.getByTestId("profile-notify-browser").click();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("profile-unsaved")).toHaveCount(0);
  expect(texts).toEqual([]);

  // The message is gone by the time the page asks for its text.
  await bensPage.route(TEXT_PATH, (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ code: "not_found", error: "vom Test", requestId: "e2e-test" }),
    }),
  );
  guard.allowStatus(404, TEXT_PATH);
  await postMessages(page, main, [`<@${bensId}> gleich weg`]);
  await expect.poll(() => texts.length).toBe(1);
  await bensPage.waitForTimeout(500);
  expect((await desktopOf(bensPage)).asked).toBe(0);
  await bensPage.unroute(TEXT_PATH);

  // The session ends while the page waits for the text: what it then gets is no longer shown.
  let answer: (() => Promise<void>) | null = null;
  await bensPage.route(TEXT_PATH, (route) => {
    answer = () => route.fulfill({ json: { title: "Anna", body: "zu spät" } });
  });
  await postMessages(page, main, [`<@${bensId}> beim Abmelden`]);
  await expect.poll(() => answer !== null).toBe(true);
  const other = await bensPage.context().newPage();
  await other.goto("/");
  await signOut(other);
  await expect(bensPage.getByTestId("signed-out")).toBeVisible();
  await (answer as unknown as () => Promise<void>)();
  await bensPage.waitForTimeout(500);
  expect((await desktopOf(bensPage)).asked).toBe(0);
});

test("the number on the app's icon follows the unread mentions", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await inDesktopApp(bensPage);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await openProfile(bensPage);
  const last = async () => (await desktopOf(bensPage)).badges.at(-1);
  await expect.poll(last).toBe(0);

  await postMessages(page, main, [`<@${bensId}> eins`, `<@${bensId}> zwei`]);
  await expect.poll(last).toBe(2);
  // Back to the conversation within the page, which keeps the app's record of the number.
  await bensPage.goBack();
  await expectConversation(bensPage, main.name);
  await expect.poll(last).toBe(0);
});

test("a click on a notification in the app opens its message, also while the page is still loading", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [message] = await postMessages(page, main, ["hier"]);
  await inDesktopApp(bensPage);
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await openProfile(bensPage);
  const request = { type: "open", spaceId: main.spaceId, conversationId: main.id, messageId: message?.id };

  await deliver(bensPage, request);
  await expect(bensPage).toHaveURL(new RegExp(`/m/${message?.id}$`));

  // The app hands the request over before the page listens: it waits for it.
  await openProfile(bensPage);
  await deliverAtStart(bensPage, request);
  await bensPage.reload();
  await expect(bensPage).toHaveURL(new RegExp(`/m/${message?.id}$`));
  // Something the page does not know does no harm.
  await deliver(bensPage, { type: "open", spaceId: "x", conversationId: main.id, messageId: message?.id });
  await deliver(bensPage, { type: "unknown" });
});

test("the app's menu opens the quick switcher and the shortcuts, but not over an open dialog", async ({ page }) => {
  await inDesktopApp(page);
  const person = newPerson();
  await signUp(page, person);
  await expectShell(page, person);

  await deliver(page, { type: "command", command: "switcher" });
  await expect(page.getByTestId("quick-switcher")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("quick-switcher")).toHaveCount(0);

  await deliver(page, { type: "command", command: "shortcuts" });
  await expect(page.getByTestId("shortcuts-dialog")).toBeVisible();
  // A dialog is open: the menu's command does not cover it with another.
  await deliver(page, { type: "command", command: "switcher" });
  await page.waitForTimeout(300);
  await expect(page.getByTestId("quick-switcher")).toHaveCount(0);
  await expect(page.getByTestId("shortcuts-dialog")).toBeVisible();
});
