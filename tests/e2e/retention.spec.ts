import type { Locator, Page } from "@playwright/test";
import {
  apiError,
  cancelAlert,
  confirmAlert,
  createSpace,
  memberRow,
  muteEvents,
  openView,
  roleOption,
  signUp,
} from "./support/app.ts";
import {
  bodies,
  call,
  createChannel,
  expectConversation,
  history,
  mainChannel,
  openChannelSettings,
  openChannelTab,
  openConversation,
  openDirect,
  ownMemberId,
  postMessages,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { mailWithLinkTo } from "./support/mailbox.ts";
import { newPerson } from "./support/sign-in.ts";

/** Chooses a period in the open form and saves it. */
async function setPeriod(page: Page, field: string, value: string, save: string): Promise<void> {
  await page.getByTestId(field).selectOption(value);
  await page.getByTestId(save).click();
}

test("an Owner sets for how long messages are kept, sees what goes, and takes it back", async ({
  page,
  newSession,
}) => {
  const { anna, bensPage, space, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, ["Alt", "Neu"]);
  // Until there is a period, nobody reads about one.
  await expect(bodies(bensPage)).toHaveCount(2);
  await expect(bensPage.getByTestId("history-retention")).toHaveCount(0);

  await openView(page, "settings");
  const channels = page.getByTestId("retention-channels-state");
  await expect(page.getByTestId("retention-channels")).toHaveValue("forever");
  await expect(page.getByTestId("retention-save")).toBeDisabled();
  // How long traces of a message stay after it is deleted.
  await expect(page.getByTestId("retention-traces")).toContainText("85 Tage");

  await setPeriod(page, "retention-channels", "90", "retention-save");
  await expect(page.getByTestId("alert-dialog")).toContainText("älter ist als 90 Tage");
  await cancelAlert(page);
  await expect(page.getByTestId("retention-unsaved")).toBeVisible();
  await page.getByTestId("retention-save").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-retention-saved")).toBeVisible();

  // It waits for a week: until then everything stays, and every Owner has an email.
  await expect(channels).toHaveAttribute("data-next-days", "90");
  await expect(channels).not.toHaveAttribute("data-days", /.*/);
  const from = Date.parse((await channels.getAttribute("data-from")) ?? "");
  expect(Math.abs(from - Date.now() - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(60 * 60 * 1000);
  const mail = await mailWithLinkTo(anna.email, `${new URL(page.url()).origin}/s/${space.slug}`);
  expect(mail.Subject).toContain("werden künftig gelöscht");

  // Everybody reads it at the beginning of the history, without loading the page anew.
  await expect(bensPage.getByTestId("history-retention")).toContainText("nach 90 Tagen gelöscht");
  await expect(bodies(bensPage)).toHaveText(["Alt", "Neu"]);
  // A channel says it as well, but what the Space has set is taken back there.
  await openConversation(page, main.name);
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-retention-state")).toHaveAttribute("data-next-days", "90");
  await expect(page.getByTestId("channel-retention-state-take-back")).toHaveCount(0);
  await page.getByTestId("channel-settings-close").click();

  await openView(page, "settings");
  await page.getByTestId("space-audit-log-link").click();
  await expect(page.locator('[data-action="space.retention_changed"]').getByTestId("audit-entry-text")).toContainText(
    `${anna.name} hat die Aufbewahrung in Channels von unbegrenzt auf 90 Tage geändert`,
  );

  await openView(page, "settings");
  await page.reload();
  await expect(page.getByTestId("retention-channels")).toHaveValue("90");
  await page.getByTestId("retention-channels-state-take-back").click();
  await expect(channels).not.toHaveAttribute("data-next-days", /.*/);
  await expect(page.getByTestId("retention-channels")).toHaveValue("forever");
  await expect(bensPage.getByTestId("history-retention")).toHaveCount(0);
});

test("a period can be any number of days up to ten years, for direct messages too", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const direct = await openDirect(page, space, [await ownMemberId(page, space)]);
  await openView(page, "settings");
  await page.getByTestId("retention-directMessages").selectOption("other");
  const days = page.getByTestId("retention-directMessages-days");
  await days.fill("3651");
  await page.getByTestId("retention-save").click();
  await expect(days).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("retention-directMessages-error")).toHaveAttribute("data-code", "invalid");
  await days.fill("14");
  await expect(days).not.toHaveAttribute("aria-invalid", "true");
  await page.getByTestId("retention-save").click();
  await confirmAlert(page);
  await expect(page.getByTestId("retention-directMessages-state")).toHaveAttribute("data-next-days", "14");
  await expect(page.getByTestId("retention-channels-state")).not.toHaveAttribute("data-next-days", /.*/);

  // Taken back in another tab, which this one does not hear of: what it still knows overwrites nothing, and no number
  // stays behind here.
  const settled = await muteEvents(page);
  await page.reload();
  await expect(days).toHaveValue("14");
  await settled();
  const elsewhere = await page.context().newPage();
  await elsewhere.goto(page.url());
  await expect(elsewhere.getByTestId("retention-directMessages-days")).toHaveValue("14");
  await elsewhere.getByTestId("retention-directMessages-state-take-back").click();
  await expect(elsewhere.getByTestId("retention-directMessages")).toHaveValue("forever");
  await elsewhere.close();
  guard.allowStatus(412, /^\/api\/v1\/spaces\/[^/]+\/retention$/);
  await setPeriod(page, "retention-channels", "30", "retention-save");
  await confirmAlert(page);
  await page.getByTestId("space-retention").getByTestId("conflict-discard").click();
  await expect(page.getByTestId("retention-channels")).toHaveValue("forever");
  await expect(page.getByTestId("retention-directMessages")).toHaveValue("forever");
  await expect(days).toHaveCount(0);
  await setPeriod(page, "retention-directMessages", "30", "retention-save");
  await confirmAlert(page);
  await expect(page.getByTestId("retention-directMessages-state")).toHaveAttribute("data-next-days", "30");

  // The own chat is empty and says so all the same.
  await page.goto(`/s/${space.slug}/c/${direct.id}`);
  await expect(page.getByTestId("history-empty").getByTestId("history-retention")).toContainText("nach 30 Tagen");
});

test("a channel gets a period of its own; a member reads it there and cannot change it", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-retention-period")).toHaveValue("space");
  await setPeriod(page, "channel-retention-period", "30", "channel-retention-save");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-retention-saved")).toBeVisible();
  await expect(page.getByTestId("channel-retention-state")).toHaveAttribute("data-next-days", "30");
  // The dialog stays open: the channel's other settings are a form of their own.
  await expect(page.getByTestId("channel-dialog")).toBeVisible();

  await expect(bensPage.getByTestId("history-retention")).toContainText("nach 30 Tagen");
  await openChannelSettings(bensPage);
  await openChannelTab(bensPage, "settings");
  await expect(bensPage.getByTestId("channel-settings-retention")).toContainText("nach 30 Tagen");
  await expect(bensPage.getByTestId("channel-retention")).toHaveCount(0);

  // Longer applies at once and asks nothing; taking it back does the same here, as the Space keeps forever.
  await page.getByTestId("channel-retention-state-take-back").click();
  await expect(page.getByTestId("channel-retention-state")).not.toHaveAttribute("data-next-days", /.*/);
  await expect(page.getByTestId("channel-retention-period")).toHaveValue("space");
  await expect(bensPage.getByTestId("channel-settings-retention")).toHaveCount(0);
});

test("what the server refuses after the prompt comes into view above the buttons of the channel's dialog", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openConversation(page, (await mainChannel(page, space)).name);
  guard.allowStatus(500, /\/retention$/);
  await page.route(/\/conversations\/[^/]+\/retention$/, (route) => route.fulfill(apiError(500, "internal")));
  await page.setViewportSize({ width: 1000, height: 560 });
  await openChannelSettings(page);
  await page.getByTestId("channel-retention-period").selectOption("30");
  // "Set" stands right above the buttons of the dialog: the error takes its place and pushes it below them.
  const footer = page.getByTestId("channel-dialog").locator('[data-slot="dialog-footer"]');
  const gap = async (element: Locator) => {
    const [above, below] = [await element.boundingBox(), await footer.boundingBox()];
    return above === null || below === null ? Number.NaN : below.y - (above.y + above.height);
  };
  const set = page.getByTestId("channel-retention-save");
  const body = page.getByTestId("channel-dialog").locator('[data-slot="dialog-body"]');
  await expect(async () => {
    await body.evaluate((node, by) => node.scrollBy({ top: 12 - by }), await gap(set));
    expect(Math.abs((await gap(set)) - 12)).toBeLessThan(1);
  }).toPass();
  await set.click();
  await confirmAlert(page);
  const error = page.getByTestId("channel-retention-error");
  await expect(error).toBeVisible();
  await expect.poll(() => gap(error)).toBeGreaterThanOrEqual(0);
});

test("a period chosen for a channel stays while its other settings are saved, and taken back it is its own again", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openConversation(page, (await mainChannel(page, space)).name);
  await openChannelSettings(page);
  const period = page.getByTestId("channel-retention-period");
  // The Space keeps everything as well: the channel says so for itself, which applies at once.
  await setPeriod(page, "channel-retention-period", "forever", "channel-retention-save");
  await expect(page.getByTestId("toast-retention-saved")).toBeVisible();
  await expect(period).toHaveValue("forever");

  await period.selectOption("90");
  await openChannelTab(page, "info");
  await page.getByTestId("channel-settings-topic").fill("Alles Wichtige");
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(page.getByTestId("channel-settings-form")).not.toHaveAttribute("data-unsaved", /.*/);
  await expect(page.getByTestId("channel-settings-topic")).toHaveValue("Alles Wichtige");
  await expect(period).toHaveValue("90");
  await openChannelTab(page, "settings");
  await page.getByTestId("channel-retention-save").click();
  await confirmAlert(page);
  const state = page.getByTestId("channel-retention-state");
  await expect(state).toHaveAttribute("data-next-days", "90");
  await page.getByTestId("channel-retention-state-take-back").click();
  await expect(state).not.toHaveAttribute("data-next-days", /.*/);
  await expect(period).toHaveValue("forever");

  // With nothing left to decide, saving closes the dialog.
  await openChannelTab(page, "info");
  await page.getByTestId("channel-settings-topic").fill("Alles");
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("channel-settings-form")).toHaveCount(0);
});

test("an Owner sets the period of a private channel they do not belong to; an Admin sets none", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage, space } = await spaceWithTwo(page, newSession);
  const secret = await createChannel(bensPage, space, "personal", { private: true });
  await postMessages(bensPage, secret, ["Nur für uns"]);
  await openView(page, "settings");
  const row = page.getByTestId("private-channel-row").and(page.locator('[data-name="personal"]'));
  await row.getByTestId("private-channel-change").click();
  await expect(page.getByTestId("private-channel-retention-dialog")).toBeVisible();
  await setPeriod(page, "channel-retention-period", "365", "channel-retention-save");
  await confirmAlert(page);
  await expect(page.getByTestId("channel-retention-state")).toHaveAttribute("data-next-days", "365");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("private-channel-retention-dialog")).toBeHidden();
  await expect(row.getByTestId("private-channel-period")).toContainText("365");

  await openConversation(bensPage, "personal");
  await expect(bensPage.getByTestId("history-retention")).toContainText("nach 365 Tagen");

  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "admin").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();
  await openView(bensPage, "settings");
  await expect(bensPage.getByTestId("settings-name")).toBeVisible();
  await expect(bensPage.getByTestId("space-retention")).toHaveCount(0);
});

test("an open history drops what retention deleted, without loading anything", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const posted = await postMessages(page, main, ["Eins", "Zwei", "Drei"]);
  // The server deletes by the clock, days after a message was sent. The page hears of it with one event, which the test
  // says in its place.
  let expire: (seq: number) => Promise<void> = async () => {};
  await page.routeWebSocket(/\/ws$/, (socket) => {
    socket.connectToServer().onMessage((data) => socket.send(data));
    expire = async (seq) => {
      const last = await call<{ createdAt: string }>(
        page,
        "GET",
        `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${posted[seq - 1]?.id}`,
      );
      socket.send(
        JSON.stringify({
          type: "messages.expired",
          spaceId: main.spaceId,
          conversationId: main.id,
          seq,
          saidUntil: last.createdAt,
          pinCount: 0,
        }),
      );
    };
  });
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  await expect(bodies(page)).toHaveText(["Eins", "Zwei", "Drei"]);
  await expire(2);
  await expect(bodies(page)).toHaveText(["Drei"]);
  await expect(page.getByTestId("history-start")).toHaveText("Ältere Nachrichten wurden gelöscht.");
  await expire(3);
  await expect(page.getByTestId("history-empty")).toContainText("Keine Nachrichten mehr");
  await expect(history(page)).toHaveAttribute("data-at-end", "true");
});
