import type { Page } from "@playwright/test";
import { addMember, cancelAlert, confirmAlert, type SpaceSeed, openView, signUp } from "./support/app.ts";
import {
  addToChannel,
  bodyAt,
  call,
  channelMemberRow,
  conversationLink,
  createChannel,
  messageAt,
  expectConversation,
  memberOption,
  openChannelMembers,
  openConversation,
  ownMemberId,
  postMessages,
  spaceWithTwo,
  storedMessages,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { addToGroup, createGroup, groupOption, groupRow, notifiedMessages, removeFromGroup } from "./support/groups.ts";
import { openThread, suggestion, thread } from "./support/interaction.ts";
import { newPerson, type Person } from "./support/keycloak.ts";
import { fakeBrowser, recordIn, setLooking, shownIn, workerOf } from "./support/notifications.ts";

/** One more person joins the space whose view the owner is on; afterwards their page is in it. */
async function anotherMember(owner: Page, newSession: () => Promise<Page>, space: SpaceSeed): Promise<[Person, Page]> {
  const person = newPerson();
  const personsPage = await newSession();
  await signUp(personsPage, person);
  await addMember(owner, personsPage, space);
  return [person, personsPage];
}

test("a group mention notifies the members of the group in the channel as if each had been named, and nobody outside it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [, cleosPage] = await anotherMember(page, newSession, space);
  const [, dorasPage] = await anotherMember(page, newSession, space);
  const [bensId, cleosId, dorasId] = await Promise.all([
    ownMemberId(bensPage, space),
    ownMemberId(cleosPage, space),
    ownMemberId(dorasPage, space),
  ]);
  // Ben and Cleo belong to the channel, Dora does not; all three belong to the group.
  const channel = await createChannel(page, space, "projekt");
  await addToChannel(page, channel, bensId);
  await addToChannel(page, channel, cleosId);
  const design = await createGroup(page, main.spaceId, "design", "Design");
  for (const memberId of [bensId, cleosId, dorasId]) {
    await addToGroup(page, design, memberId);
  }
  // The service worker shows the notifications (3.14); it records them here, and nobody sits in front of the windows.
  const workers = [];
  for (const watcher of [bensPage, cleosPage]) {
    await fakeBrowser(watcher, { access: "granted", focused: false });
    await watcher.reload();
    await expectConversation(watcher, main.name);
    await expect(watcher.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
    const worker = await workerOf(watcher);
    await recordIn(worker);
    await setLooking(worker, false);
    workers.push({ watcher, worker });
  }

  const [message] = await postMessages(page, channel, [`<@&${design.id}> bitte drüberschauen`]);
  for (const { watcher, worker } of workers) {
    await expect.poll(() => shownIn(worker)).toHaveLength(1);
    const [shown] = await shownIn(worker);
    expect(shown?.tag).toBe(message?.id);
    // The notification names the group by its handle, like a member by name.
    expect(shown?.body).toBe("@design bitte drüberschauen");
    // It counts as a mention on the channel, as one by name would.
    await expect(conversationLink(watcher, channel.name)).toHaveAttribute("data-mentions", "1");
  }
  // Dora is in the group, but not in the channel: she learns nothing of it. Her notification would have been written in
  // the same transaction as Ben's and Cleo's.
  expect(await notifiedMessages(dorasPage)).not.toContain(message?.id);
  expect(await notifiedMessages(bensPage)).toContain(message?.id);
});

test("the Groups page: create, fill, change and delete a group; the @ list offers it and the mention shows its members", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await openView(page, "groups");
  await expect(page.getByTestId("groups-empty")).toBeVisible();
  await page.getByTestId("group-create").click();
  await expect(page.getByTestId("create-group-dialog")).toBeVisible();
  // The handle gets the typing aid of a channel's name.
  await page.getByTestId("group-handle-input").fill("Design Team");
  await expect(page.getByTestId("group-handle-input")).toHaveValue("design-team");
  await page.getByTestId("group-name-input").fill("Design");
  await page.getByTestId("create-group-submit").click();
  await expect(page.getByTestId("toast-group-created")).toBeVisible();
  const row = groupRow(page, "design-team");
  await expect(row).toHaveAttribute("data-member-count", "0");
  const groupId = await row.getAttribute("data-group-id");
  expect(groupId).not.toBeNull();

  // Every member sees the group; a member without the switch manages none.
  await openView(bensPage, "groups");
  await expect(groupRow(bensPage, "design-team")).toBeVisible();
  await expect(bensPage.getByTestId("group-create")).toHaveCount(0);
  await expect(groupRow(bensPage, "design-team").getByTestId("group-menu")).toHaveCount(0);

  // Anna adds Ben and herself.
  await row.getByTestId("group-members-open").click();
  await expect(page.getByTestId("group-members-dialog")).toBeVisible();
  await expect(page.getByTestId("group-members-empty")).toBeVisible();
  await page.getByTestId("group-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await memberOption(page, ben).click();
  await memberOption(page, anna).click();
  await page.getByTestId("add-group-members-submit").click();
  await expect(page.getByTestId("toast-group-members-added")).toBeVisible();
  await expect(page.getByTestId("group-member-row")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("group-members-dialog")).toBeHidden();
  await expect(row).toHaveAttribute("data-member-count", "2");
  // Ben's page hears of it without reloading.
  await expect(groupRow(bensPage, "design-team")).toHaveAttribute("data-member-count", "2");

  await row.getByTestId("group-menu").click();
  await page.getByTestId("group-edit").click();
  await expect(page.getByTestId("edit-group-dialog")).toBeVisible();
  await page.getByTestId("group-name-input").fill("Gestaltung");
  await page.getByTestId("edit-group-submit").click();
  await expect(page.getByTestId("toast-group-saved")).toBeVisible();
  await expect(row.getByTestId("group-name")).toHaveText("Gestaltung");

  // The @ list offers the group by its handle; the field shows the handle, the ID is stored.
  await openConversation(page, main.name);
  const input = page.getByTestId("composer-input");
  await input.pressSequentially("@design");
  await expect(page.getByTestId("suggestions")).toHaveAttribute("data-kind", "member");
  // The list has its heading; the group's second line names it and counts its members.
  await expect(page.getByTestId("suggestions-heading")).toHaveText("Mitglieder und Gruppen");
  await expect(suggestion(page, `group:${groupId}`).getByTestId("suggestion-detail")).toHaveText(
    "Gruppe Gestaltung · 2 Mitglieder",
  );
  // The dot between the parts is for the eye only.
  await expect(
    suggestion(page, `group:${groupId}`).getByTestId("suggestion-detail").locator('[aria-hidden="true"]'),
  ).toHaveText("·");
  await suggestion(page, `group:${groupId}`).click();
  await expectField(input).toHaveValue("@design-team ");
  await input.pressSequentially("bitte schauen");
  await input.press("Enter");
  const mention = bodyAt(page, 1).getByTestId("mention");
  await expect(mention).toHaveAttribute("data-mention", "group");
  await expect(mention).toHaveText("@design-team");
  expect((await storedMessages(page, main)).map((message) => message.body)).toEqual([`<@&${groupId}> bitte schauen`]);

  // On hover and on focus the mention shows the group's members.
  const card = page.getByTestId("group-mention-card");
  await mention.hover();
  await expect(card).toBeVisible();
  await expect(card.getByTestId("group-mention-name")).toHaveText("Gestaltung");
  await expect(card.getByTestId("group-mention-detail")).toHaveText("@design-team · 2 Mitglieder");
  await expect(card.getByTestId("group-mention-detail").locator('[aria-hidden="true"]')).toHaveText("·");
  await expect(card.getByTestId("group-mention-member")).toHaveCount(2);
  // Each member with their presence; Anna is marked as herself.
  await expect(card.getByTestId("presence")).toHaveCount(2);
  await expect(card.getByTestId("group-mention-member").filter({ hasText: "(du)" })).toHaveCount(1);
  await page.mouse.move(0, 0);
  await expect(card).toBeHidden();
  await mention.focus();
  await expect(card).toBeVisible();
  await expect(mention).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();

  // Ben gets the message with the group in it through the event.
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 1).getByTestId("mention")).toHaveText("@design-team");

  // Taking someone out of the group asks first.
  await openView(page, "groups");
  await row.getByTestId("group-members-open").click();
  await expect(page.getByTestId("group-member-row")).toHaveCount(2);
  const bensRow = page.locator('[data-testid="group-member-row"][data-self="false"]');
  await bensRow.getByTestId("group-member-remove").click();
  await cancelAlert(page);
  await expect(page.getByTestId("group-member-row")).toHaveCount(2);
  await bensRow.getByTestId("group-member-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-group-member-removed")).toBeVisible();
  await expect(page.getByTestId("group-member-row")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("group-members-dialog")).toBeHidden();
  await expect(row).toHaveAttribute("data-member-count", "1");

  // Deleting asks first. The old message keeps the token as text.
  await row.getByTestId("group-menu").click();
  await page.getByTestId("group-delete").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-group-deleted")).toBeVisible();
  await expect(page.getByTestId("groups-empty")).toBeVisible();
  await openConversation(page, main.name);
  await page.reload();
  await expect(bodyAt(page, 1)).toHaveText(`<@&${groupId}> bitte schauen`);
  await expect(bodyAt(page, 1).getByTestId("mention")).toHaveCount(0);
});

test('"Add" in a channel takes in the active members of a group once, without a standing link', async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [cleo, cleosPage] = await anotherMember(page, newSession, space);
  const [bensId, cleosId] = await Promise.all([ownMemberId(bensPage, space), ownMemberId(cleosPage, space)]);
  const channel = await createChannel(page, space, "werkstatt", {
    private: true,
  });
  const crew = await createGroup(page, main.spaceId, "werkstatt-team", "Werkstatt");
  await addToGroup(page, crew, bensId);
  await addToGroup(page, crew, cleosId);

  await openConversation(page, channel.name);
  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-row")).toHaveCount(1);
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("add-channel-members-submit")).toBeDisabled();
  await groupOption(page, "werkstatt-team").click();
  await expect(groupOption(page, "werkstatt-team")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("toast-channel-members-added")).toBeVisible();
  await expect(channelMemberRow(page, ben)).toBeVisible();
  await expect(channelMemberRow(page, cleo)).toBeVisible();
  await expect(page.getByTestId("channel-member-row")).toHaveCount(3);
  await expect(conversationLink(cleosPage, channel.name)).toBeVisible();

  // The channel keeps no link to the group: whoever leaves the group stays in the channel.
  await removeFromGroup(page, crew, bensId);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-members-dialog")).toBeHidden();
  await openChannelMembers(page);
  await expect(channelMemberRow(page, ben)).toBeVisible();
  await expect(conversationLink(bensPage, channel.name)).toBeVisible();
});

test("with the switch in the settings, members create groups and manage the ones they created", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await createGroup(page, main.spaceId, "leitung", "Leitung");
  await openView(bensPage, "groups");
  await expect(groupRow(bensPage, "leitung")).toBeVisible();
  await expect(bensPage.getByTestId("group-create")).toHaveCount(0);

  // Anna allows it; Ben's page follows without a reload.
  await openView(page, "settings");
  await page.getByTestId("setting-membersMayManageGroups").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await bensPage.getByTestId("group-create").click();
  await bensPage.getByTestId("group-handle-input").fill("kaffee");
  await bensPage.getByTestId("group-name-input").fill("Kaffeerunde");
  await bensPage.getByTestId("create-group-submit").click();
  await expect(bensPage.getByTestId("toast-group-created")).toBeVisible();
  // His own group he manages, Anna's not.
  await expect(groupRow(bensPage, "kaffee").getByTestId("group-menu")).toBeVisible();
  await expect(groupRow(bensPage, "leitung").getByTestId("group-menu")).toHaveCount(0);
  await expect(groupRow(bensPage, "kaffee")).toHaveAttribute("data-member-count", "0");
});

test("a group mention in a reply notifies who does not follow the thread, without making them follow, until they read it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const design = await createGroup(page, main.spaceId, "design", "Design");
  await addToGroup(page, design, bensId);
  const [root] = await postMessages(page, main, ["Das neue Logo"]);
  const reply = (body: string) =>
    call<{ id: string }>(
      page,
      "POST",
      `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${root?.id}/replies`,
      {
        clientId: crypto.randomUUID(),
        body,
      },
    );

  // Ben does not look at the thread: the reply notifies him, and it stays unread.
  await openView(bensPage, "members");
  const first = await reply(`<@&${design.id}> was meint ihr?`);
  await expect.poll(() => notifiedMessages(bensPage)).toContain(first.id);

  // Opening the thread reads it, and he still does not follow it.
  await bensPage.bringToFront();
  await openConversation(bensPage, main.name);
  await openThread(bensPage, messageAt(bensPage, 1));
  await expect(thread(bensPage).getByTestId("thread-follow")).toHaveAttribute("data-following", "false");
  await expect.poll(() => notifiedMessages(bensPage)).not.toContain(first.id);

  // With the thread open, the next one is read as it arrives: only the notice tells the thread to report it, and the
  // notice exists only once the notification job has run.
  const reported = bensPage.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith(`/messages/${root?.id}/thread/read-state`),
  );
  const second = await reply(`<@&${design.id}> und jetzt?`);
  await expect(thread(bensPage).getByTestId("thread-replies").getByTestId("message")).toHaveCount(2);
  await reported;
  await expect.poll(() => notifiedMessages(bensPage)).not.toContain(second.id);
  await expect(thread(bensPage).getByTestId("thread-follow")).toHaveAttribute("data-following", "false");
});
