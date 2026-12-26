import type { Page } from "@playwright/test";
import { memberRow, openProfile, openView, spacePath } from "./support/app.ts";
import {
  call,
  conversationLink,
  expectConversation,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { presence } from "./support/interaction.ts";
import {
  expectSettled,
  fakeBrowser,
  knownTo,
  recordIn,
  setLooking,
  shownBy,
  shownIn,
  textRequests,
  workerOf,
} from "./support/notifications.ts";
import { expectNotice, pauseFor, resume } from "./support/quiet.ts";

// What stands next to the status of somebody who has paused their notifications: no more than that.
const PAUSED = "Benachrichtigungen pausiert";

test("pausing in one tab silences the other, and nothing is caught up afterwards", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await fakeBrowser(bensPage, { access: "granted" });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await openView(bensPage, "members");
  const front = await bensPage.context().newPage();
  await fakeBrowser(front, { access: "granted" });
  await front.goto(spacePath(space.slug));
  await expect(front.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  await setLooking(worker, false);
  const asked = textRequests(bensPage.context());

  await pauseFor(front, "two_hours");
  await expectNotice(front, "paused");
  // The tab in the background hears of it as well.
  await expectNotice(bensPage, "paused");

  // The message counts as always, and nothing reports it.
  const link = conversationLink(bensPage, main.name);
  const [quiet] = await postMessages(page, main, [`<@${bensId}> eins`]);
  await expect(link).toHaveAttribute("data-mentions", "1");
  await expect.poll(() => knownTo(worker)).toContain(quiet?.id);
  await expectSettled(worker);
  expect(await shownIn(worker)).toEqual([]);
  expect(asked, "the worker fetches no text during a pause").toEqual([]);
  for (const tab of [bensPage, front]) {
    expect(await shownBy(tab), "no tab shows anything itself").toEqual([]);
  }

  // After the pause the next message is reported; the one from the pause stays in the counter and is not caught up.
  await resume(front);
  await expectNotice(bensPage, null);
  const [loud] = await postMessages(page, main, [`<@${bensId}> zwei`]);
  await expect.poll(async () => (await shownIn(worker)).map((notification) => notification.tag)).toEqual([loud?.id]);
  await expectSettled(worker);
  expect(await shownIn(worker)).toHaveLength(1);
  await expect(link).toHaveAttribute("data-mentions", "2");
});

test("others see that somebody has paused their notifications, but not until when", async ({ page, newSession }) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const direct = await openDirect(page, space, [bensId]);
  await openView(page, "members");
  const row = memberRow(page, ben);
  await expect(presence(row, bensId)).toHaveAttribute("data-status", "online");
  await expect(row.getByTestId("notifications-paused")).toHaveCount(0);

  // An own time, at the far end of what the form offers for tomorrow.
  await bensPage.getByTestId("account-menu").click();
  await bensPage.getByTestId("quiet-pause").click();
  await bensPage.getByTestId("quiet-custom").click();
  const dialog = bensPage.getByTestId("pause-dialog");
  await dialog.getByTestId("schedule-time").fill("23:47");
  await dialog.getByTestId("schedule-date").fill(isoDay(1));
  await dialog.getByTestId("schedule-submit").click();
  await expect(dialog).toHaveCount(0);
  await bensPage.getByTestId("account-menu").click();
  await expect(bensPage.getByTestId("quiet-notice")).toContainText("23:47");
  await bensPage.keyboard.press("Escape");

  // Ben is still there, with the mark next to his status: in the member list, in the sidebar and in the header.
  const link = conversationLink(page, ben.name);
  for (const place of [row, link]) {
    await expect(place.getByTestId("notifications-paused")).toHaveText(PAUSED);
    await expect(presence(place, bensId)).toHaveAttribute("data-status", "online");
    await expect(place).not.toContainText("23:47");
  }
  await openConversation(page, ben.name);
  await expect(page).toHaveURL(new RegExp(`/c/${direct.id}`));
  const header = page.getByTestId("conversation-header");
  await expect(header.getByTestId("notifications-paused")).toHaveText(PAUSED);

  await resume(bensPage);
  await expect(header.getByTestId("notifications-paused")).toHaveCount(0);
  await expect(link.getByTestId("notifications-paused")).toHaveCount(0);
});

test("outside the working hours the notifications are paused, unless the person wants them anyway", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  await openProfile(bensPage);
  // The zone comes from the browser, and the hours start out as Monday to Friday, nine to five.
  const zone = bensPage.getByTestId("profile-time-zone");
  await expect(zone).toHaveAttribute("data-chosen", "false");
  await expect(zone.locator("option:checked")).toContainText(await browserZone(bensPage));
  await expect(bensPage.getByTestId("profile-hours-enabled")).toHaveAttribute("aria-checked", "false");
  await bensPage.getByTestId("profile-hours-enabled").click();
  await expect(bensPage.getByTestId("profile-hours-from")).toHaveValue("09:00");
  await expect(bensPage.getByTestId("profile-hours-to")).toHaveValue("17:00");
  const days = bensPage.getByTestId("profile-hours-weekday");
  await expect(days).toHaveCount(7);
  await expect(days.and(bensPage.locator('[aria-checked="true"]'))).toHaveCount(5);

  // Only the day three days from now: this moment is outside, whatever the time and the zone.
  const only = (new Date().getUTCDay() + 2) % 7;
  for (const [index, day] of (await days.all()).entries()) {
    await day.setChecked(index === only);
  }
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("toast-profile-saved")).toBeVisible();
  await expectNotice(bensPage, "outside");

  // Others learn no more than that he has paused them.
  await openView(page, "members");
  const mark = page.getByTestId("notifications-paused");
  await expect(mark).toHaveText(PAUSED);

  await bensPage.getByTestId("account-menu").click();
  await bensPage.getByTestId("quiet-notify-anyway").click();
  await expectNotice(bensPage, null);
  await expect(mark).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(space.slug));
});

test("a time zone the person has chosen stays, and the profile says when the browser is in another one", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  await openProfile(bensPage);
  const zone = bensPage.getByTestId("profile-time-zone");
  const differs = bensPage.getByTestId("profile-time-zone-differs");
  await expect(zone).toHaveAttribute("data-chosen", "false");
  await expect(differs).toHaveCount(0);
  await zone.selectOption("Pacific/Auckland");
  await expect(differs).toBeVisible();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("toast-profile-saved")).toBeVisible();

  // The page starts anew and leaves the zone alone.
  await bensPage.goto(spacePath(space.slug));
  await openProfile(bensPage);
  await expect(zone).toHaveValue("Pacific/Auckland");
  await expect(zone).toHaveAttribute("data-chosen", "true");
  await bensPage.getByTestId("profile-time-zone-use").click();
  await expect(differs).toHaveCount(0);
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("profile-unsaved")).toHaveCount(0);
  await expect(zone).toHaveValue(await browserZone(bensPage));
});

test("a pause from before the tab was connected is not missed", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const late = await bensPage.context().newPage();
  // The tab has what it starts with, and its connection comes later.
  let connect = () => {};
  const held = new Promise<void>((resolve) => {
    connect = resolve;
  });
  await late.routeWebSocket(/\/ws$/, async (socket) => {
    await held;
    socket.connectToServer();
  });
  await late.goto(spacePath(space.slug));
  await expect(late.getByTestId("account-menu")).toBeVisible();
  await expect(late.getByTestId("connection-status")).not.toHaveAttribute("data-status", "open");
  await pauseFor(bensPage, "two_hours");
  await expectNotice(late, null);
  connect();
  await expectNotice(late, "paused");
});

/** The time zone the browser is in, by its own name for it. */
function browserZone(page: Page): Promise<string> {
  return page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** The day this many days from now, as a date field takes it. */
function isoDay(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

test("a server from before the pauses changes nothing, and the page says so", async ({ page, newSession }) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await pauseFor(bensPage, "one_hour");
  await expectNotice(bensPage, "paused");
  // During a rollout the change can reach a pod of the previous release: it answers with the account as it knows it.
  await bensPage.route(
    (url) => url.pathname === "/api/v1/account",
    async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.fallback();
        return;
      }
      const response = await route.fetch({ method: "GET", postData: "" });
      const { quietTime, pausedUntil, workingHours, timeZone, timeZoneChosen, ...earlier } = await response.json();
      await route.fulfill({ response, json: earlier });
    },
  );
  const failed = bensPage.getByTestId("toast-quiet-time-failed");
  await pauseFor(bensPage, "two_hours");
  await expect(failed).toBeVisible();
  await expect(bensPage.getByTestId("toast-quiet-time")).toHaveCount(0);
  // The pause from before goes on, here as well.
  await expectNotice(bensPage, "paused");

  await bensPage.reload();
  await bensPage.getByTestId("account-menu").click();
  await bensPage.getByTestId("quiet-pause").click();
  await bensPage.getByTestId("quiet-custom").click();
  const dialog = bensPage.getByTestId("pause-dialog");
  await dialog.getByTestId("schedule-time").fill("23:47");
  await dialog.getByTestId("schedule-date").fill(isoDay(1));
  await dialog.getByTestId("schedule-submit").click();
  await expect(failed).toBeVisible();
  await expect(bensPage.getByTestId("toast-quiet-time")).toHaveCount(0);
  // The dialog keeps the time he has chosen, and the next attempt reaches a pod that knows pauses.
  await expect(dialog.getByTestId("schedule-time")).toHaveValue("23:47");
  await expect(dialog.getByTestId("schedule-date")).toHaveValue(isoDay(1));
  await bensPage.unrouteAll();
  await dialog.getByTestId("schedule-submit").click();
  await expect(dialog).toHaveCount(0);
  await bensPage.getByTestId("account-menu").click();
  await expect(bensPage.getByTestId("quiet-notice")).toContainText("23:47");
});

test("a reminder that falls due during a pause comes after it", async ({ page, newSession }) => {
  test.setTimeout(300_000);
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  const [said] = await postMessages(page, main, ["Bitte prüfen"]);
  await fakeBrowser(bensPage, { access: "granted" });
  // Keeps what the page hears of the reminder, to say it once more later.
  let again = () => {};
  let deaf = false;
  await bensPage.routeWebSocket(/\/ws$/, (socket) => {
    socket.connectToServer().onMessage((data) => {
      if (deaf && typeof data === "string" && data.includes('"quiet.changed"')) {
        return;
      }
      socket.send(data);
      if (typeof data === "string" && data.includes('"notification.created"') && data.includes('"reminder"')) {
        again = () => socket.send(data);
      }
    });
  });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  await setLooking(worker, false);
  // The server reminds on its own clock, a minute from now at the earliest: the test waits for that.
  const saved = `/api/v1/spaces/${main.spaceId}/saved-messages/${said?.id}`;
  await call(bensPage, "PUT", saved, { remindAt: new Date(Date.now() + 65_000).toISOString() });
  await pauseFor(bensPage, "two_hours");

  // The counter goes on, and nothing says so: neither the browser nor the open window.
  await expect(bensPage.getByTestId("nav-saved")).toHaveAttribute("data-due", "1", { timeout: 180_000 });
  await expectSettled(worker);
  expect(await shownIn(worker)).toEqual([]);
  const reminder = bensPage.getByTestId("toast-reminder");
  await expect(reminder).toHaveCount(0);

  await resume(bensPage);
  await expect(reminder).toContainText("Bitte prüfen");
  await expect
    .poll(async () => (await shownIn(worker)).map((notification) => notification.body))
    .toEqual(["Bitte prüfen"]);

  // A worker of the previous release holds nothing back: what it sends during a pause does not come up either. The page
  // asks the server before it leaves the reminder out.
  await reminder.getByRole("button", { name: "Schließen" }).click();
  await expect(reminder).toHaveCount(0);
  await pauseFor(bensPage, "one_hour");
  await expectNotice(bensPage, "paused");
  const texts: string[] = [];
  bensPage.on("request", (request) => {
    if (new URL(request.url()).pathname === `${saved}/notification`) {
      texts.push(request.url());
    }
  });
  const asked = bensPage.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/account");
  again();
  await (await asked).finished();
  await expectNotice(bensPage, "paused");
  expect(texts).toEqual([]);
  await expect(reminder).toHaveCount(0);

  // He resumes, and the page has not heard of it when the reminder arrives: the answer of the server counts.
  deaf = true;
  const { etag } = await call<{ etag: string }>(bensPage, "GET", "/api/v1/account");
  await call(bensPage, "PATCH", "/api/v1/account", { pausedUntil: null }, etag);
  await expectNotice(bensPage, "paused");
  again();
  await expect(reminder).toContainText("Bitte prüfen");
});
