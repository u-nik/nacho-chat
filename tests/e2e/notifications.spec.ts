import { createSpace, openProfile, openView, railItem, signOut, signUp, spacePath } from "./support/app.ts";
import {
  addToChannel,
  changeChannel,
  conversationLink,
  createChannel,
  expectConversation,
  mainChannel,
  messageAt,
  openConversation,
  ownMemberId,
  postMessages,
  sendMessage,
  setNotificationLevel,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { openThread, replyInThread } from "./support/interaction.ts";
import { newPerson } from "./support/keycloak.ts";
import {
  accountOf,
  clickNotification,
  expectNotified,
  fakeBrowser,
  knownTo,
  recordIn,
  setFocused,
  shownBy,
  shownIn,
  textRequests,
  unsubscribedBy,
  wake,
  workerOf,
} from "./support/notifications.ts";

const SUBSCRIPTION_PATH = "/api/v1/session/push-subscription";
const ACCOUNT_PATH = "/api/v1/account";
// The request for what the notification shows for a message.
const TEXT_PATH = /^\/api\/v1\/spaces\/[^/]+\/notifications\/[^/]+$/;

// A response in the API's error format, as a test returns it in the API's place.
function refusal(status: number, code: string) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify({ code, error: "vom Test", requestId: "e2e-test" }),
  };
}

test("a muted conversation does not report unread messages, but does report mentions", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const level = bensPage.getByTestId("notification-level");
  const link = conversationLink(bensPage, main.name);
  const rail = railItem(bensPage, space.slug);

  // By default a channel reports only mentions.
  await expect(level).toHaveAttribute("data-level", "mentions");
  await expect(link).toHaveAttribute("data-muted", "false");
  await level.click();
  await expect(bensPage.getByTestId("notification-level-content")).toBeVisible();
  await expect(bensPage.getByTestId("notification-level-mentions")).toHaveAttribute("aria-checked", "true");
  await bensPage.getByTestId("notification-level-muted").click();
  await expect(level).toHaveAttribute("data-level", "muted");
  await expect(link).toHaveAttribute("data-muted", "true");

  // Ben looks elsewhere; Anna writes, once without and once with a mention.
  await openView(bensPage, "members");
  await postMessages(page, main, ["ohne Erwähnung", `<@${bensId}> mit Erwähnung`]);
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(link.getByTestId("unread-count")).toHaveCount(0);
  await expect(rail).toHaveAttribute("data-mentions", "1");
  await expect(rail).toHaveAttribute("data-unread", "0");

  // The choice belongs to the membership: it still applies after a reload.
  await bensPage.reload();
  await expect(link).toHaveAttribute("data-muted", "true");
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect(link).toHaveAttribute("data-unread", "0");
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Unmuted again, it counts like any other.
  await openConversation(bensPage, main.name);
  // Ben reads what has accumulated: that settles the mention.
  await expect(link).toHaveAttribute("data-mentions", "0");
  await expect(level).toHaveAttribute("data-level", "muted");
  await level.click();
  await bensPage.getByTestId("notification-level-all").click();
  await expect(level).toHaveAttribute("data-level", "all");
  await expect(link).toHaveAttribute("data-muted", "false");
  await openView(bensPage, "members");
  await postMessages(page, main, ["wieder laut"]);
  await expect(link).toHaveAttribute("data-unread", "1");
  await expect(rail).toHaveAttribute("data-unread", "1");
});

test("a followed thread no longer counts at the Space once its conversation is muted", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const rail = railItem(bensPage, space.slug);
  const level = bensPage.getByTestId("notification-level");
  await sendMessage(page, "Wer schaut sich das an?");
  // Ben replies and thereby follows the thread.
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "Ich");
  await openView(bensPage, "members");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Danke");
  await expect(rail).toHaveAttribute("data-threads", "1");

  // Ben picks the level at the conversation; he does not open the thread, so it stays unread.
  await openConversation(bensPage, main.name);
  await level.click();
  await bensPage.getByTestId("notification-level-muted").click();
  await expect(level).toHaveAttribute("data-level", "muted");
  await expect(rail).toHaveAttribute("data-threads", "0");

  await level.click();
  await bensPage.getByTestId("notification-level-mentions").click();
  await expect(level).toHaveAttribute("data-level", "mentions");
  await expect(rail).toHaveAttribute("data-threads", "1");

  // A command changes the level without a response of its own: the page learns it through the event, like another
  // device.
  const input = bensPage.getByTestId("composer-input");
  await input.fill("/mute");
  await input.press("Enter");
  await expect(level).toHaveAttribute("data-level", "muted");
  await expect(rail).toHaveAttribute("data-threads", "0");
  await input.fill("/unmute");
  await input.press("Enter");
  await expect(level).toHaveAttribute("data-level", "mentions");
  await expect(rail).toHaveAttribute("data-threads", "1");
});

test("a followed thread no longer counts, even if the list learns of something new while the muted conversation loads", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const rail = railItem(bensPage, space.slug);
  await sendMessage(page, "Wer schaut sich das an?");
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "Ich");
  await openView(bensPage, "members");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Danke");
  await expect(rail).toHaveAttribute("data-threads", "1");
  await openConversation(bensPage, main.name);

  // The test holds the single fetch after the event until a new message has changed the list: its response then no
  // longer makes it into the list.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding = false;
  await bensPage.route(
    (url) => url.pathname === `/api/v1/spaces/${main.spaceId}/conversations/${main.id}`,
    async (route) => {
      if (route.request().method() === "GET") {
        holding = true;
        await held;
      }
      await route.fallback();
    },
  );
  const input = bensPage.getByTestId("composer-input");
  await input.fill("/mute");
  await input.press("Enter");
  await expect.poll(() => holding).toBe(true);
  const [later] = await postMessages(page, main, ["Noch etwas"]);
  await expect(messageAt(bensPage, later?.seq ?? 0)).toBeVisible();
  release();
  await expect(bensPage.getByTestId("notification-level")).toHaveAttribute("data-level", "muted");
  await expect(rail).toHaveAttribute("data-threads", "0");
  await bensPage.unrouteAll({ behavior: "ignoreErrors" });
});

test("if fetching the conversation that another device mutes fails, its thread in a Space nobody shows still no longer counts", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const rail = railItem(bensPage, space.slug);
  await sendMessage(page, "Wer schaut sich das an?");
  await openThread(bensPage, messageAt(bensPage, 1));
  await replyInThread(bensPage, "Ich");

  // Ben switches to a Space of his own: nobody shows the first Space's list anymore.
  const other = await createSpace(bensPage);
  await expect(railItem(bensPage, other.slug)).toHaveAttribute("aria-current", "page");
  await openThread(page, messageAt(page, 1));
  await replyInThread(page, "Danke");
  await expect(rail).toHaveAttribute("data-threads", "1");

  // The server does not answer the single fetch that the event triggers.
  guard.allowStatus(500, `/api/v1/spaces/${main.spaceId}/conversations/${main.id}`);
  let failed = 0;
  await bensPage.route(
    (url) => url.pathname === `/api/v1/spaces/${main.spaceId}/conversations/${main.id}`,
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      failed += 1;
      await route.fulfill(refusal(500, "internal"));
    },
  );
  await setNotificationLevel(bensPage, main, "muted");
  await expect.poll(() => failed).toBeGreaterThan(0);
  // The client retries the failed fetch twice, after one and after two seconds, before it gives up.
  await expect(rail).toHaveAttribute("data-threads", "0", { timeout: 20_000 });
  await bensPage.unrouteAll({ behavior: "ignoreErrors" });
});

test("the counter of another Space does not include its muted conversations", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const loud = await createChannel(page, space, "laut");
  await addToChannel(page, loud, bensId);
  await expect(conversationLink(bensPage, loud.name)).toBeVisible();
  await bensPage.getByTestId("notification-level").click();
  await bensPage.getByTestId("notification-level-muted").click();
  await expect(conversationLink(bensPage, main.name)).toHaveAttribute("data-muted", "true");

  // Ben switches to a Space of his own: nobody shows the first Space's list anymore.
  const other = await createSpace(bensPage);
  const rail = railItem(bensPage, space.slug);
  await expect(railItem(bensPage, other.slug)).toHaveAttribute("aria-current", "page");
  await expect(rail).toHaveAttribute("data-unread", "0");

  // Three messages in the muted channel, one in the unmuted one: only that one counts, and the mention separately.
  await postMessages(page, main, ["stumm 1", "stumm 2", `<@${bensId}> stumm, aber gemeint`]);
  await postMessages(page, loud, ["laut 1"]);
  await expect(rail).toHaveAttribute("data-mentions", "1");
  await expect(rail).toHaveAttribute("data-unread", "1");
});

test("what a fetch of the conversation brings is not lost with the person's own choice of level", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const topic = bensPage.getByTestId("conversation-topic");
  const level = bensPage.getByTestId("notification-level");
  // Ben hears of the first topic through an event and fetches the conversation on its own for it.
  await changeChannel(page, main, { topic: "Erstes Thema" });
  await expect(topic).toHaveText("Erstes Thema");

  // Ben's next two fetches of the conversation stall: the one for the second topic and the one that the event for his
  // own choice triggers. The response to the choice reaches him only after that and aborts the second fetch.
  const detailPath = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}`;
  let reads = 0;
  let secondRead = () => {};
  const bothReading = new Promise<void>((resolve) => {
    secondRead = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await bensPage.route(
    (url) => url.pathname === detailPath,
    async (route) => {
      if (route.request().method() !== "GET" || reads >= 2) {
        await route.fallback();
        return;
      }
      reads += 1;
      if (reads === 2) {
        secondRead();
      }
      await released;
      // The page has discarded the fetch by now: nobody answers it anymore.
      await route.abort().catch(() => {});
    },
  );
  await bensPage.route(
    (url) => url.pathname === `${detailPath}/notification-level`,
    async (route) => {
      const response = await route.fetch();
      await bothReading;
      await route.fulfill({ response });
    },
  );

  await changeChannel(page, main, { topic: "Zweites Thema" });
  await expect.poll(() => reads).toBe(1);
  await level.click();
  await bensPage.getByTestId("notification-level-muted").click();
  await expect(level).toHaveAttribute("data-level", "muted");
  // The second topic arrived with neither of the aborted fetches: a new one, after the choice, brings it.
  await expect(topic).toHaveText("Zweites Thema");
  release();
  await bensPage.unrouteAll({ behavior: "ignoreErrors" });
});

test("/mute mutes the conversation, /unmute gives it back the level of its kind", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const level = page.getByTestId("notification-level");
  const link = conversationLink(page, main.name);
  const input = page.getByTestId("composer-input");
  await expect(level).toHaveAttribute("data-level", "mentions");

  // The page learns what the command changes like any other device of the person: through an event.
  await input.fill("/mute");
  await input.press("Enter");
  await expect(level).toHaveAttribute("data-level", "muted");
  await expect(link).toHaveAttribute("data-muted", "true");
  await expect(input).toHaveValue("");

  await input.fill("/unmute");
  await input.press("Enter");
  await expect(level).toHaveAttribute("data-level", "mentions");
  await expect(link).toHaveAttribute("data-muted", "false");
  await expect(page.getByTestId("message")).toHaveCount(0);
});

test("the notification methods are in the profile and belong to the account", async ({ page }) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "denied" });
  await signUp(page, person);
  await openProfile(page);
  const browser = page.getByTestId("profile-notify-browser");
  const push = page.getByTestId("profile-notify-push");
  const email = page.getByTestId("profile-notify-email");

  // A new account is notified through every method.
  for (const way of [browser, push, email]) {
    await expect(way).toHaveAttribute("aria-checked", "true");
  }
  await email.click();
  await expect(email).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("profile-unsaved")).toBeVisible();
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(page.getByTestId("profile-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(email).toHaveAttribute("aria-checked", "false");
  await expect(browser).toHaveAttribute("aria-checked", "true");
  await expect(push).toHaveAttribute("aria-checked", "true");

  // What depends on the browser is shown separately: here the person has blocked notifications, and the page cannot ask
  // again.
  const device = page.getByTestId("device-notifications");
  await expect(device).toHaveAttribute("data-access", "denied");
  await expect(device).toHaveAttribute("data-push", "off");
  await expect(page.getByTestId("notification-access")).toBeVisible();
  await expect(page.getByTestId("notification-allow")).toHaveCount(0);
  await expect(page.getByTestId("push-state")).toHaveCount(0);
});

test("the browser reports what concerns the person while they are not looking and want it", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await fakeBrowser(bensPage, { access: "granted", focused: false });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const worker = await workerOf(bensPage);
  const asked = textRequests(bensPage);

  // A channel reports only mentions: one of the two messages comes through.
  const [, mention] = await postMessages(page, main, ["nur so", `<@${bensId}> schau mal`]);
  await expect.poll(() => shownBy(bensPage)).toHaveLength(1);
  expect(asked).toEqual([mention?.id]);
  expect(await shownBy(bensPage)).toEqual([
    {
      title: `${anna.name} in #${main.name} (${space.name})`,
      body: `@${ben.name} schau mal`,
      tag: mention?.id,
      data: { spaceId: main.spaceId, conversationId: main.id, messageId: mention?.id, url: mention?.permalink },
    },
  ]);

  // When Ben sits in front of the window, he sees the counters: the page hears of the message and does not report it.
  await setFocused(bensPage, true);
  const [watched] = await postMessages(page, main, [`<@${bensId}> und das`]);
  await expect.poll(() => knownTo(worker)).toContain(watched?.id);
  expect(await shownBy(bensPage)).toHaveLength(1);
  expect(asked, "the page fetches no text for someone who is looking").toEqual([mention?.id]);

  // Without the switch in the profile it stays quiet as well.
  await setFocused(bensPage, false);
  await openProfile(bensPage);
  await bensPage.getByTestId("profile-notify-browser").click();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("toast-profile-saved")).toBeVisible();
  const [unwanted] = await postMessages(page, main, [`<@${bensId}> und noch eins`]);
  await expect.poll(() => knownTo(worker)).toContain(unwanted?.id);
  expect(await shownBy(bensPage)).toHaveLength(1);
  expect(asked, "without the switch the page fetches no text").toEqual([mention?.id]);
});

test("if another tab turns notifications off in the profile, the tab in the background stays quiet too", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await fakeBrowser(bensPage, { access: "granted", focused: false });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  // The tab in the background shows the profile: its switch shows what the tab knows about the account.
  await openProfile(bensPage);
  const known = bensPage.getByTestId("profile-notify-browser");
  await expect(known).toHaveAttribute("aria-checked", "true");
  const [first] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expect.poll(() => shownBy(bensPage)).toHaveLength(1);

  // A second tab of the same browser, which Ben sits in front of: he turns notifications off there.
  const front = await bensPage.context().newPage();
  await fakeBrowser(front, { access: "granted", focused: true });
  await front.goto(spacePath(space.slug));
  await openProfile(front);
  await front.getByTestId("profile-notify-browser").click();
  await front.getByTestId("profile-save").click();
  await expect(front.getByTestId("toast-profile-saved")).toBeVisible();
  // The tab in the background hears nothing of the save.
  await expect(known).toHaveAttribute("aria-checked", "true");

  // It asks before it shows anything: with the next message it knows and stays quiet. The account arrives only after
  // the text: when the switch flips, everything a notification would need is there, and the notification would already
  // be shown if the page did not check again after the fetches.
  const textAnswered = bensPage.waitForResponse((response) => TEXT_PATH.test(new URL(response.url()).pathname));
  await bensPage.route(
    (url) => url.pathname === ACCOUNT_PATH,
    async (route) => {
      if (route.request().method() === "GET") {
        await textAnswered;
      }
      await route.fallback();
    },
  );
  await postMessages(page, main, [`<@${bensId}> zwei`]);
  await textAnswered;
  await expect(known).toHaveAttribute("aria-checked", "false");
  expect((await shownBy(bensPage)).map((notification) => notification.tag)).toEqual([first?.id]);
});

test("if the text cannot be fetched, the page only says that there is something new", async ({
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // The tab is in the background: there every retry of a fetch waits until the tab is in front again.
  await fakeBrowser(bensPage, { access: "granted", focused: false, hidden: true });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const asked = textRequests(bensPage);
  guard.allowStatus(503, TEXT_PATH);
  guard.allowStatus(404, TEXT_PATH);
  let answer: ReturnType<typeof refusal> | null = refusal(503, "internal");
  await bensPage.route(
    (url) => TEXT_PATH.test(url.pathname),
    (route) => (answer === null ? route.fallback() : route.fulfill(answer)),
  );

  const [failed] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expect
    .poll(() => shownBy(bensPage))
    .toEqual([
      {
        title: "Nacho",
        body: "Es gibt Neues für dich.",
        tag: failed?.id,
        data: { spaceId: main.spaceId, conversationId: main.id, messageId: failed?.id, url: "/" },
      },
    ]);

  // Nobody reports a message that no longer exists; the next one comes through as usual afterwards.
  answer = refusal(404, "not_found");
  const [gone] = await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expect.poll(() => asked).toContain(gone?.id);
  answer = null;
  const [third] = await postMessages(page, main, [`<@${bensId}> drei`]);
  await expect
    .poll(async () => (await shownBy(bensPage)).map((notification) => notification.tag))
    .toEqual([failed?.id, third?.id]);
});

test("on sign-out the browser forgets what it knew about the account", async ({ page, guard }) => {
  guard.allowSignedOut();
  const person = newPerson();
  await fakeBrowser(page, { access: "granted" });
  await signUp(page, person);
  await openProfile(page);
  await expect(page.getByTestId("device-notifications")).toHaveAttribute("data-push", "on");
  const worker = await workerOf(page);
  // The page has told the service worker who is signed in.
  await expect.poll(() => accountOf(worker)).not.toBeNull();
  // What an open page reports to it when it hears of a notification.
  const heard = "0193a5b0-0000-7000-8000-000000000001";
  await page.evaluate(async (messageId) => {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: "seen", messageId });
  }, heard);
  await expect.poll(() => knownTo(worker)).toEqual([heard]);

  // The next push to this browser would start from scratch, for whoever is signed in then; and the push service no
  // longer wakes it.
  await signOut(page);
  await expect.poll(() => knownTo(worker)).toEqual([]);
  expect(await accountOf(worker)).toBeNull();
  expect(await unsubscribedBy(page)).toBe(1);
});

test("a bar invites the person to allow notifications while the browser has not been asked; once dismissed, it stays away in that browser", async ({
  page,
}) => {
  await fakeBrowser(page, { access: "default" });
  await signUp(page, newPerson());
  const prompt = page.getByTestId("notification-prompt");
  await expect(prompt).toBeVisible();
  await expect(prompt).toHaveAccessibleName("Benachrichtigungen erlauben");

  // With the bar, the button that had the focus disappears: the focus moves on, as with Tab.
  await page.getByTestId("notification-prompt-dismiss").click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId("app-shell").locator(":focus")).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(prompt).toHaveCount(0);

  // Notifications can still be allowed in the profile.
  await openProfile(page);
  await expect(page.getByTestId("device-notifications")).toHaveAttribute("data-access", "default");
  await expect(page.getByTestId("notification-allow")).toBeVisible();
});

test('on "Allow" in the bar the browser asks; with the answer the bar disappears, and Web Push subscribes', async ({
  page,
}) => {
  const endpoint = await fakeBrowser(page, { access: "default" });
  await signUp(page, newPerson());
  const signedUp = page.waitForRequest(
    (request) => request.method() === "PUT" && new URL(request.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("notification-prompt-allow").click();
  await expect(page.getByTestId("toast-notifications-allowed")).toBeVisible();
  await expect(page.getByTestId("notification-prompt")).toHaveCount(0);
  await expect(page.getByTestId("app-shell").locator(":focus")).toHaveCount(1);
  expect((await signedUp).postDataJSON()).toEqual({ endpoint });
  await openProfile(page);
  await expect(page.getByTestId("device-notifications")).toHaveAttribute("data-access", "granted");
});

test("if the person blocks it in the browser, a notice says where to change it; if they close the prompt, the bar stays", async ({
  page,
}) => {
  await fakeBrowser(page, { access: "default", answer: "default" });
  await signUp(page, newPerson());
  const prompt = page.getByTestId("notification-prompt");
  await page.getByTestId("notification-prompt-allow").click();
  await expect(page.getByTestId("notification-prompt-allow")).toBeEnabled();
  await expect(prompt).toBeVisible();

  await page.evaluate(() => {
    Notification.requestPermission = async () => {
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => "denied" });
      return "denied";
    };
  });
  await page.getByTestId("notification-prompt-allow").click();
  await expect(page.getByTestId("toast-notifications-blocked")).toContainText("blockiert");
  await expect(prompt).toHaveCount(0);
});

test("whoever chooses in the profile to be notified neither in the browser nor via Web Push does not see the bar", async ({
  page,
}) => {
  await fakeBrowser(page, { access: "default" });
  await signUp(page, newPerson());
  await expect(page.getByTestId("notification-prompt")).toBeVisible();
  await openProfile(page);
  await page.getByTestId("profile-notify-browser").click();
  await expect(page.getByTestId("notification-prompt")).toBeVisible();
  await page.getByTestId("profile-notify-push").click();
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(page.getByTestId("notification-prompt")).toHaveCount(0);
});

test("with permission and the switch the browser subscribes to Web Push, and without them it unsubscribes again", async ({
  page,
}) => {
  const person = newPerson();
  const endpoint = await fakeBrowser(page, { access: "default" });
  await signUp(page, person);
  await openProfile(page);
  const device = page.getByTestId("device-notifications");
  await expect(device).toHaveAttribute("data-access", "default");
  await expect(device).toHaveAttribute("data-push", "off");

  // The browser asks only after the click. With the permission it gives the server the address of its push service.
  const signedUp = page.waitForRequest(
    (request) => request.method() === "PUT" && new URL(request.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("notification-allow").click();
  await expect(device).toHaveAttribute("data-access", "granted");
  await expect(device).toHaveAttribute("data-push", "on");
  expect((await signedUp).postDataJSON()).toEqual({ endpoint });
  // The button is gone; the focus is on the section that now says what the state is.
  await expect(page.getByTestId("notification-allow")).toHaveCount(0);
  await expect(device).toBeFocused();
  await expect(page.getByTestId("push-state")).toBeVisible();
  await expect(page.getByTestId("push-retry")).toHaveCount(0);

  // The switch in the profile withdraws the subscription: at the push service and at the server.
  const signedOff = page.waitForRequest(
    (request) => request.method() === "DELETE" && new URL(request.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("profile-notify-push").click();
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  await expect(device).toHaveAttribute("data-push", "off");
  expect((await (await signedOff).response())?.status()).toBe(204);
  expect(await unsubscribedBy(page)).toBe(1);
});

test("the server does not accept an address that is not a push service", async ({ page, guard }) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "granted", endpoint: "https://nacho-postgres.nacho.svc/wecken" });
  guard.allowStatus(400, SUBSCRIPTION_PATH);
  await signUp(page, person);
  await openProfile(page);
  const device = page.getByTestId("device-notifications");
  // The server was the cause, not the push service: the profile says so with the reference of the server's response.
  await expect(device).toHaveAttribute("data-push", "failed");
  await expect(page.getByTestId("push-state")).toBeVisible();
  await expect(page.getByTestId("push-reference")).toBeVisible();

  // The person can try again; the server sticks to its answer.
  const again = page.waitForResponse(
    (response) => response.request().method() === "PUT" && new URL(response.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("push-retry").click();
  // The button disappears while the attempt runs: the focus is on the section that says what the state is.
  await expect(device).toBeFocused();
  expect((await again).status()).toBe(400);
  await expect(device).toHaveAttribute("data-push", "failed");
  await expect(page.getByTestId("push-retry")).toBeVisible();
  await expect(device).toBeFocused();
});

test("if the browser's push service refuses, the profile says the push service was the cause", async ({ page }) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "granted", pushRefused: true });
  await signUp(page, person);
  await openProfile(page);
  await expect(page.getByTestId("device-notifications")).toHaveAttribute("data-push", "refused");
  await expect(page.getByTestId("push-retry")).toBeVisible();
  await expect(page.getByTestId("push-reference")).toHaveCount(0);
});

test("if the server is not answering at the moment, the browser retries the subscription; it unsubscribes even without the server", async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await fakeBrowser(page, { access: "granted" });
  guard.allowStatus(503, SUBSCRIPTION_PATH);
  // The first subscription and every unsubscription fail at the server.
  let puts = 0;
  await page.route(
    (url) => url.pathname === SUBSCRIPTION_PATH,
    (route) => {
      const method = route.request().method();
      if (method === "PUT") {
        puts += 1;
      }
      return method === "DELETE" || (method === "PUT" && puts === 1)
        ? route.fulfill(refusal(503, "internal"))
        : route.fallback();
    },
  );
  await signUp(page, person);
  await openProfile(page);
  const device = page.getByTestId("device-notifications");
  await expect(device).toHaveAttribute("data-push", "on");
  expect(puts).toBe(2);

  // The browser is unsubscribed at the push service; the server forgets the address with the next push.
  const signedOff = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === SUBSCRIPTION_PATH,
  );
  await page.getByTestId("profile-notify-push").click();
  await page.getByTestId("profile-save").click();
  expect((await signedOff).status()).toBe(503);
  await expect(device).toHaveAttribute("data-push", "off");
  expect(await unsubscribedBy(page)).toBe(1);
});

test("a push shows what is new; the click opens the message in the open window", async ({ page, newSession }) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  // Ben closes the app: from here on only the service worker learns what happens.
  await bensPage.goto("about:blank");

  // The test waits for each notification before it writes the next message: this fixes the order in which they are
  // created.
  const [first] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expectNotified(bensPage, [first?.id ?? ""]);
  const [second] = await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expectNotified(bensPage, [second?.id ?? "", first?.id ?? ""]);
  // A device's first push shows only the newest notification, not everything that has accumulated.
  await wake(worker);
  expect(await shownIn(worker)).toEqual([
    {
      title: `${anna.name} in #${main.name} (${space.name})`,
      body: `@${ben.name} zwei`,
      tag: second?.id,
      data: { spaceId: main.spaceId, conversationId: main.id, messageId: second?.id, url: second?.permalink },
    },
  ]);
  // The device knows what that push found: the first message does not come later as new.
  expect(await knownTo(worker)).toEqual([first?.id, second?.id]);

  // Every further push shows what the device does not know yet, in the order of creation.
  const [third] = await postMessages(page, main, [`<@${bensId}> drei`]);
  await expectNotified(bensPage, [third?.id ?? "", second?.id ?? "", first?.id ?? ""]);
  const [fourth] = await postMessages(page, main, [`<@${bensId}> vier`]);
  await expectNotified(bensPage, [fourth?.id ?? "", third?.id ?? "", second?.id ?? "", first?.id ?? ""]);
  await wake(worker);
  // A push without anything new shows the newest one again, in its old place: the browser wants to see one for every
  // push.
  await wake(worker);
  const shown = await shownIn(worker);
  expect(shown.map((notification) => notification.tag)).toEqual([second?.id, third?.id, fourth?.id, fourth?.id]);

  // Ben opens the app again and clicks the notification for the third message.
  await bensPage.goto(spacePath(space.slug));
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const clicked = shown[1];
  expect(clicked).toBeDefined();
  if (clicked !== undefined) {
    await clickNotification(worker, clicked);
  }
  await expect(bensPage).toHaveURL(new RegExp(`/s/${space.slug}/c/${main.id}/m/${third?.id}$`));
  await expectConversation(bensPage, main.name);
  await expect(messageAt(bensPage, 3)).toHaveAttribute("data-anchor", "true");
});
