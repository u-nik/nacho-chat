import type { Page } from "@playwright/test";
import { expectShell, openProfile, railItem, signOut, signUp } from "./support/app.ts";
import {
  expectConversation,
  mainChannel,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  postReply,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson, signIn } from "./support/keycloak.ts";

// Under these names the stand-ins below keep what the page did on the window.
const PROMPTS = "nachoE2eInstallPrompts";
const BADGES = "nachoE2eBadges";

/**
 * From its next load on, the page hears only the offers to install that the test makes with `offerInstall`: Chromium
 * would make its own at a moment the test does not choose. The page counts how often it asked one to show.
 */
async function controlInstallOffers(page: Page): Promise<void> {
  await page.addInitScript(
    ({ prompts }) => {
      Object.defineProperty(window, prompts, { value: 0, writable: true });
      window.addEventListener(
        "beforeinstallprompt",
        (event) => {
          if (!("nachoE2e" in event)) {
            event.stopImmediatePropagation();
          }
        },
        { capture: true },
      );
    },
    { prompts: PROMPTS },
  );
}

/** The browser offers to install the app, as Chromium does once the app meets its conditions. */
async function offerInstall(page: Page): Promise<void> {
  await page.evaluate((prompts) => {
    const offer = Object.assign(new Event("beforeinstallprompt"), {
      nachoE2e: true,
      prompt: async () => {
        const counted = window as unknown as Record<string, number>;
        counted[prompts] = (counted[prompts] ?? 0) + 1;
      },
      userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
    });
    window.dispatchEvent(offer);
  }, PROMPTS);
}

/** From its next load on, the page records what it shows on the app's icon: 0 for cleared. */
async function recordBadges(page: Page): Promise<void> {
  await page.addInitScript(
    ({ badges }) => {
      const shown: number[] = [];
      Object.defineProperty(window, badges, { value: shown });
      Navigator.prototype.setAppBadge = async (count?: number) => {
        shown.push(count ?? 0);
      };
      Navigator.prototype.clearAppBadge = async () => {
        shown.push(0);
      };
    },
    { badges: BADGES },
  );
}

/**
 * From its next load on, the page runs as the installed app, in a window of its own (display mode `standalone`), and
 * records what it shows on the app's icon. Chromium shows no badge for a page it has not installed.
 */
async function installedApp(page: Page): Promise<void> {
  await recordBadges(page);
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => matchMedia(query === "(display-mode: browser)" ? "not all" : query);
  });
}

function shownBadges(page: Page): Promise<number[]> {
  return page.evaluate((badges) => [...(Reflect.get(window, badges) as number[])], BADGES);
}

/** Requests of the page for the list of notifications, the one the app's icon counts from. */
function notificationLists(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/notifications") {
      asked.push(request.url());
    }
  });
  return asked;
}

/** Waits until the server lists the notification about this message for the person of the page. */
async function notified(page: Page, messageId: string): Promise<void> {
  await expect
    .poll(async () => {
      const list = (await (await page.request.get("/api/v1/notifications?limit=100")).json()) as {
        items: { messageId: string }[];
      };
      return list.items.some((item) => item.messageId === messageId);
    })
    .toBe(true);
}

// How long the app collects changes before it asks for the badge's number again (APP_BADGE_PACE_MS in
// apps/web/src/constants/chat.ts), and a margin.
const BADGE_PACE_MS = 2000 + 1000;

/** The number the app shows on its icon at the moment; undefined while it has shown none. */
function lastBadge(page: Page): Promise<number | undefined> {
  return page.evaluate((badges) => (Reflect.get(window, badges) as number[]).at(-1), BADGES);
}

test("Chromium finds everything it needs to install the app, from the application's own origin", async ({ page }) => {
  const person = newPerson();
  await signUp(page, person);
  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.status()).toBe(200);
  expect(manifest.headers()["content-type"]).toBe("application/manifest+json");
  // The name can change with the next start of the installation.
  expect(manifest.headers()["cache-control"]).toBe("no-cache");
  const body = (await manifest.json()) as { icons: { src: string }[] };
  // The local cluster gives its app no name of its own: the product name applies.
  expect(body).toMatchObject({ name: "Nacho", short_name: "Nacho", start_url: "/", scope: "/", display: "standalone" });
  for (const icon of [...body.icons, { src: "/apple-touch-icon.png" }]) {
    const file = await page.request.get(icon.src);
    expect(file.status(), icon.src).toBe(200);
    expect(file.headers()["content-type"], icon.src).toBe("image/png");
  }

  const document = await page.reload();
  expect(document?.headers()["content-security-policy"]).toContain("manifest-src 'self'");
  await expectShell(page, person);
  // Chromium's own verdict, on which its offer to install and Lighthouse rely.
  const session = await page.context().newCDPSession(page);
  await expect.poll(async () => (await session.send("Page.getInstallabilityErrors")).installabilityErrors).toEqual([]);
});

test("where the browser offers to install the app, the account menu asks it to; the offer holds once", async ({
  page,
}) => {
  await controlInstallOffers(page);
  await signUp(page, newPerson());
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-profile")).toBeVisible();
  await expect(page.getByTestId("install-app")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await offerInstall(page);
  await page.getByTestId("account-menu").click();
  await page.getByTestId("install-app").click();
  await expect.poll(() => page.evaluate((prompts) => Reflect.get(window, prompts), PROMPTS)).toBe(1);
  await expect(page.getByTestId("account-menu-content")).toBeHidden();

  // Used up: the browser makes a new offer when it wants to.
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-profile")).toBeVisible();
  await expect(page.getByTestId("install-app")).toHaveCount(0);
});

test("Safari on iPhone and iPad explains the way to the Home Screen next to the browser's notifications", async ({
  page,
}) => {
  const person = newPerson();
  await signUp(page, person);
  await openProfile(page);
  const section = page.getByTestId("profile-device-notifications");
  await expect(section.getByTestId("device-notifications")).toBeVisible();
  await expect(section.getByTestId("home-screen-hint")).toHaveCount(0);

  // Only the browsers of iPhone and iPad know `navigator.standalone`: false in a tab, true on the Home Screen.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "standalone", { configurable: true, get: () => false });
  });
  await page.reload();
  await expectShell(page, person);
  await expect(section.getByTestId("home-screen-hint")).toContainText("Zum Home-Bildschirm");
  await expect(section.getByTestId("home-screen-hint")).toContainText("Nacho");
});

test("the installed app counts the unread direct messages and mentions of all Spaces on its icon until sign-out", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  await installedApp(page);
  // Ben uses a tab in the browser: it asks the server for nothing that only the app's icon would show, and only clears
  // the icon once nothing is unread.
  let asked: string[] = [];
  const tab = async () => {
    const opened = await newSession();
    await recordBadges(opened);
    asked = notificationLists(opened);
    return opened;
  };
  const { anna, space, bensPage, main } = await spaceWithTwo(page, tab);
  // Anna looks at nothing that would read the messages.
  await openProfile(page);
  await expect.poll(() => lastBadge(page)).toBe(0);
  const annasId = await ownMemberId(page, space);
  const bensId = await ownMemberId(bensPage, space);

  // A message in the channel that names nobody does not count; the direct message does. The app asks at most once
  // every two seconds.
  const benInChannel = await mainChannel(bensPage, space);
  await postMessages(bensPage, benInChannel, ["Für alle"]);
  const direct = await openDirect(bensPage, space, [annasId]);
  await postMessages(bensPage, direct, ["Unter vier Augen"]);
  await expect.poll(() => lastBadge(page), { timeout: 15_000 }).toBe(1);
  await postMessages(bensPage, benInChannel, [`Schau mal, <@${annasId}>`]);
  await expect.poll(() => lastBadge(page), { timeout: 15_000 }).toBe(2);

  // What Anna reads no longer counts: the Space opens at the channel she was in last.
  await railItem(page, space.slug).click();
  await expectConversation(page, main.name);
  await expect.poll(() => lastBadge(page), { timeout: 15_000 }).toBe(1);

  // Ben's tab hears of Anna's message to him like any other notification, and still asks nothing.
  const cleared = (await shownBadges(bensPage)).length;
  const [answer] = await postMessages(page, await openDirect(page, space, [bensId]), ["Gelesen"]);
  await notified(bensPage, answer?.id ?? "");
  const since = Date.now();
  await expect.poll(() => Date.now() - since, { timeout: BADGE_PACE_MS * 2 }).toBeGreaterThan(BADGE_PACE_MS);
  expect(asked).toEqual([]);
  // Once Ben has read it, nothing is unread for him anywhere: the tab clears the icon, and sets no number.
  await openConversation(bensPage, anna.name);
  await expect.poll(async () => (await shownBadges(bensPage)).length).toBeGreaterThan(cleared);
  expect(new Set(await shownBadges(bensPage))).toEqual(new Set([0]));

  await signOut(page);
  await expect.poll(() => lastBadge(page)).toBe(0);
});

test("a mention in a reply counts on the icon, though the counters of the Space stay the same", async ({
  page,
  newSession,
}) => {
  await installedApp(page);
  const asked = notificationLists(page);
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const annasId = await ownMemberId(page, space);
  const benInChannel = await mainChannel(bensPage, space);
  const [root] = await postMessages(page, await mainChannel(page, space), ["Wer kommt mit?"]);
  if (root === undefined) {
    throw new Error("the root message was not sent");
  }
  await openProfile(page);
  await expect.poll(() => lastBadge(page)).toBe(0);
  // Whatever the app was still collecting has been asked for.
  const quiet = Date.now();
  await expect.poll(() => Date.now() - quiet, { timeout: BADGE_PACE_MS * 2 }).toBeGreaterThan(BADGE_PACE_MS);

  // The first reply makes Anna follow her thread with something unread; it counts there, not on the icon.
  await postReply(bensPage, benInChannel, root, "Ich");
  await expect(railItem(page, space.slug)).toHaveAttribute("data-threads", "1");
  // The app has asked after this change of the counters, and nothing of it is waiting any more.
  const before = asked.length;
  await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(before);
  await expect.poll(() => lastBadge(page)).toBe(0);

  // The second reply names her. The thread had something unread before: the counters stay as they are, and only the
  // notification brings the number.
  await postReply(bensPage, benInChannel, root, `Und du, <@${annasId}>?`);
  await expect.poll(() => lastBadge(page), { timeout: 15_000 }).toBe(1);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-threads", "1");
});

test("whoever signs in after an expired session does not see the number of the account before", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowSignedOut();
  await recordBadges(page);
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  // Something is unread for Ben: a tab clears the icon only once nothing is, so that cannot be what clears it here.
  await openProfile(bensPage);
  await postMessages(page, await openDirect(page, space, [await ownMemberId(bensPage, space)]), ["Noch da?"]);
  await expect(railItem(bensPage, space.slug)).toHaveAttribute("data-unread", "1");

  // Anna's session ends without a sign-out; Ben signs in on her browser.
  await page.context().clearCookies();
  await page.goto("/");
  await signIn(page, ben);
  await expectShell(page, ben);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-unread", "1");
  expect(await shownBadges(page)).toEqual([0]);
});
