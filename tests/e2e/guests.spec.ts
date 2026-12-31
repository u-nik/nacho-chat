import { randomUUID } from "node:crypto";
import {
  addMember,
  allowRole,
  apiError,
  confirmAlert,
  createSpace,
  expectInSpace,
  followReads,
  invitationRow,
  inviteGuestByEmail,
  memberRow,
  openRole,
  openSpaceMenu,
  openView,
  roleOption,
  signUp,
  spacePath,
  takeFromRole,
} from "./support/app.ts";
import {
  bodyAt,
  call,
  channelMemberRow,
  conversationLink,
  createChannel,
  expectConversation,
  joinChannel,
  mainChannel,
  memberOption,
  messageAt,
  openChannelMembers,
  openChannelMenu,
  openChannelSettings,
  openConversation,
  ownMemberId,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { createGroup, groupRow } from "./support/groups.ts";
import { newPerson } from "./support/sign-in.ts";

// Guests: invited into single channels, they see only those and whoever belongs to them.

const INVITATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations$/;

/** A day in the calendar of the browser, `days` from today, as a date field holds it. */
function dayFromNow(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

test("a guest sees only the channel they are invited into, and the others see them as a guest", async ({
  page,
  newSession,
}) => {
  // Four people sign up, one after the other.
  test.slow();
  const anna = newPerson();
  const ben = newPerson();
  const cleo = newPerson();
  const gil = newPerson();

  // Anna creates the Space with two public channels. Ben joins "shared", Cleo stays outside it.
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const shared = await createChannel(page, space, "shared");
  const elsewhere = await createChannel(page, space, "elsewhere");
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await joinChannel(bensPage, space, shared);
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);
  await joinChannel(cleosPage, space, elsewhere);

  // Anna invites Gil by email as a guest into "shared" only, until a day a month from now.
  const gilsPage = await newSession();
  await signUp(gilsPage, gil);
  await openView(page, "invitations");
  const link = await inviteGuestByEmail(page, gil.email, [shared.name], dayFromNow(30));
  await expect(invitationRow(page, gil.email).getByTestId("guest-mark")).toBeVisible();

  // The invitation says that Gil joins as a guest; after accepting, he lands in "shared".
  await gilsPage.goto(link);
  await expect(gilsPage.getByTestId("invitation-text")).toHaveAttribute("data-role", "guest");
  await gilsPage.getByTestId("invitation-accept").click();
  await expectInSpace(gilsPage, space);
  await expect(gilsPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "guest");
  await expectConversation(gilsPage, shared.name);

  // His sidebar holds "shared", the chat with himself and nothing else: neither the main channel nor the other one, no
  // directory, no new channel, no invitations.
  await expect(gilsPage.getByTestId("conversation-link")).toHaveCount(2);
  await expect(conversationLink(gilsPage, shared.name)).toBeVisible();
  await expect(conversationLink(gilsPage, main.name)).toHaveCount(0);
  await expect(conversationLink(gilsPage, elsewhere.name)).toHaveCount(0);
  await expect(gilsPage.getByTestId("nav-channels")).toHaveCount(0);
  await expect(gilsPage.getByTestId("create-channel")).toHaveCount(0);
  // The Space menu offers him the members and nothing of what the Space has built for itself.
  await openSpaceMenu(gilsPage);
  await expect(gilsPage.getByTestId("nav-members")).toBeVisible();
  await expect(gilsPage.getByTestId("nav-invitations")).toHaveCount(0);
  await expect(gilsPage.getByTestId("nav-groups")).toHaveCount(0);
  await expect(gilsPage.getByTestId("nav-integrations")).toHaveCount(0);
  await expect(gilsPage.getByTestId("nav-workflows")).toHaveCount(0);
  await gilsPage.keyboard.press("Escape");
  await expect(gilsPage.getByTestId("space-menu-content")).toBeHidden();

  // In the channel's member list: Anna, who created it, Ben and Gil himself, marked as a guest; Cleo is not there.
  await openChannelMembers(gilsPage);
  await expect(gilsPage.getByTestId("channel-member-list")).toHaveAttribute("data-complete", "true");
  await expect(channelMemberRow(gilsPage, anna)).toBeVisible();
  await expect(channelMemberRow(gilsPage, ben)).toBeVisible();
  await expect(channelMemberRow(gilsPage, gil).getByTestId("member-role")).toHaveAttribute("data-role", "guest");
  await expect(channelMemberRow(gilsPage, cleo)).toHaveCount(0);
  // The dialog has no tab for what a guest does not see.
  await expect(gilsPage.getByTestId("channel-tab-settings")).toBeVisible();
  await expect(gilsPage.getByTestId("channel-tab-workflows")).toHaveCount(0);
  await expect(gilsPage.getByTestId("channel-tab-webhooks")).toHaveCount(0);
  await gilsPage.keyboard.press("Escape");
  await expect(gilsPage.getByTestId("channel-dialog")).toBeHidden();

  // The member list of the Space shows him only those he shares a channel with, and no filter by role.
  await openView(gilsPage, "members");
  await expect(gilsPage.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  await expect(memberRow(gilsPage, anna)).toBeVisible();
  await expect(memberRow(gilsPage, ben)).toBeVisible();
  await expect(memberRow(gilsPage, cleo)).toHaveCount(0);
  await expect(gilsPage.getByTestId("member-filter")).toHaveCount(0);
  // He reads until when he is a guest.
  await expect(memberRow(gilsPage, gil).getByTestId("member-guest-until")).toBeVisible();

  // The directory of channels and the groups of the Space are not his: their pages say so instead of asking.
  await gilsPage.goto(spacePath(space.slug, "channels"));
  await expect(gilsPage.getByTestId("no-access")).toBeVisible();
  await gilsPage.goto(spacePath(space.slug, "groups"));
  await expect(gilsPage.getByTestId("no-access")).toBeVisible();

  // Ben writes in "shared", and Gil reads it.
  await openConversation(gilsPage, shared.name);
  await bensPage.reload();
  await openConversation(bensPage, shared.name);

  // A workflow switched on in "shared" starts from Ben's composer. Gil, a guest, gets neither the lightning nor the
  // channel's "Workflows": his browser does not even ask, which the guard would report as the server's 403.
  const workflows = `/api/v1/spaces/${shared.spaceId}/workflows`;
  const workflow = await call<{ id: string }>(page, "POST", workflows, {
    name: "Gruß",
    trigger: { kind: "manual" },
    bot: { name: "Greeter" },
    steps: [{ id: randomUUID(), type: "send_message", to: { kind: "run_channel" }, text: "Hallo {{trigger.member}}" }],
  });
  await call(page, "PUT", `${workflows}/${workflow.id}/publication`);
  await call(page, "PUT", `${workflows}/${workflow.id}/channels/${shared.id}`);
  await expect(bensPage.getByTestId("composer-workflows")).toBeVisible();
  await expect(gilsPage.getByTestId("composer")).toBeVisible();
  await expect(gilsPage.getByTestId("composer")).not.toHaveAttribute("data-workflows");
  await expect(gilsPage.getByTestId("composer-workflows")).toHaveCount(0);
  await openChannelMenu(gilsPage);
  await expect(gilsPage.getByTestId("conversation-menu-members")).toBeVisible();
  await expect(gilsPage.getByTestId("conversation-menu-workflows")).toHaveCount(0);
  await gilsPage.keyboard.press("Escape");
  await expect(gilsPage.getByTestId("conversation-menu-content")).toBeHidden();
  // The channel's header tells its members that a guest belongs to it.
  await expect(bensPage.getByTestId("conversation-guests")).toHaveAttribute("data-count", "1");
  // With the files beside it the header is short: its menu stays inside.
  await bensPage.setViewportSize({ width: 1024, height: 720 });
  await bensPage.getByTestId("conversation-files").click();
  await expect(bensPage.getByTestId("files")).toBeVisible();
  await expect
    .poll(async () => {
      const header = await bensPage.getByTestId("conversation-header").boundingBox();
      const menu = await bensPage.getByTestId("conversation-menu").boundingBox();
      return header !== null && menu !== null && menu.x + menu.width <= header.x + header.width;
    })
    .toBe(true);
  // In less there is no room for the whole line either: it ends before the header's buttons, not under them.
  await bensPage.setViewportSize({ width: 960, height: 720 });
  await expect
    .poll(() =>
      bensPage.getByTestId("conversation-guests").evaluate((guests) => {
        const { right, top, height } = guests.getBoundingClientRect();
        const room = guests.parentElement?.getBoundingClientRect().right ?? 0;
        return {
          tooLong: right > room + 2,
          seenBeyond: document.elementsFromPoint(right - 1, top + height / 2).includes(guests),
        };
      }),
    )
    .toEqual({ tooLong: true, seenBeyond: false });
  await bensPage.getByTestId("conversation-files").click();
  await bensPage.setViewportSize({ width: 1280, height: 720 });
  const fromBen = await sendMessage(bensPage, "Willkommen, Gil!");
  const bensSeq = Number(await fromBen.getAttribute("data-seq"));
  await expect(bodyAt(gilsPage, bensSeq)).toHaveText("Willkommen, Gil!");
  await expect(messageAt(gilsPage, bensSeq).getByTestId("guest-mark")).toHaveCount(0);

  // Gil answers, and Ben sees the mark next to his name.
  const fromGil = await sendMessage(gilsPage, "Danke!");
  const gilsSeq = Number(await fromGil.getAttribute("data-seq"));
  await expect(bodyAt(bensPage, gilsSeq)).toHaveText("Danke!");
  await expect(messageAt(bensPage, gilsSeq).getByTestId("guest-mark")).toBeVisible();

  // Cleo, a member, adds others to her channel, but no guest: Gil is listed and locked for her.
  await openConversation(cleosPage, elsewhere.name);
  await openChannelMembers(cleosPage);
  await cleosPage.getByTestId("channel-members-add").click();
  await cleosPage.getByTestId("member-search").fill(gil.name);
  await expect(memberOption(cleosPage, gil)).toHaveAttribute("data-locked", "true");
  await expect(memberOption(cleosPage, gil)).toBeDisabled();
  await expect(memberOption(cleosPage, gil)).toHaveAccessibleDescription(
    "Gäste fügt nur hinzu, wer Gäste verwalten darf.",
  );
  await expect(
    cleosPage.getByTestId("member-options").getByText("Gäste fügt nur hinzu, wer Gäste verwalten darf."),
  ).toBeVisible();
  await cleosPage.keyboard.press("Escape");

  // A guest belongs to no group: the group's picker lists Gil locked, and Ben selectable.
  await createGroup(page, main.spaceId, "kunden-team", "Kunden");
  await openView(page, "groups");
  await groupRow(page, "kunden-team").getByTestId("group-members-open").click();
  await expect(page.getByTestId("group-members-dialog")).toBeVisible();
  await page.getByTestId("group-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(memberOption(page, gil)).toHaveAttribute("data-locked", "true");
  await expect(memberOption(page, gil)).toBeDisabled();
  await expect(memberOption(page, gil)).toHaveAccessibleDescription("Gäste gehören keiner Gruppe an.");
  await expect(page.getByTestId("member-options").getByText("Gäste gehören keiner Gruppe an.")).toBeVisible();
  await expect(memberOption(page, ben)).toHaveAttribute("data-locked", "false");
  await expect(memberOption(page, ben)).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("group-members-dialog")).toBeHidden();

  // A channel with a guest does not become the main channel: its dialog says why instead of offering it.
  await openConversation(page, shared.name);
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-main")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-main-lock")).toHaveAttribute("data-lock", "guests");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-dialog")).toBeHidden();

  // Anna, who sees the whole Space, filters the member list down to the guests: only Gil remains, with his last day.
  await openView(page, "members");
  await page.getByTestId("member-filter").selectOption("guest");
  await expect(page.getByTestId("member-list")).toHaveAttribute("data-filter", "guest");
  await expect(page.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
  await expect(memberRow(page, gil).getByTestId("member-role")).toHaveAttribute("data-role", "guest");
  await expect(memberRow(page, gil).getByTestId("member-guest-until")).toBeVisible();
  // Ben, a member, sees that Gil is a guest and not until when.
  await openView(bensPage, "members");
  await expect(bensPage.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  await expect(memberRow(bensPage, gil).getByTestId("member-role")).toHaveAttribute("data-role", "guest");
  await expect(memberRow(bensPage, gil).getByTestId("member-guest-until")).toHaveCount(0);

  // The settings count members and guests apart, and keep the numbers when they are saved.
  await openView(page, "settings");
  await expect(page.getByTestId("space-usage-members")).toHaveAttribute("data-count", "3");
  await expect(page.getByTestId("space-usage-guests")).toHaveAttribute("data-count", "1");
  await page.getByTestId("setting-invitationLinksEnabled").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("space-usage-guests")).toHaveAttribute("data-count", "1");

  // Guests address a whole channel only where members may: without that, the switch on their role is locked.
  const mention = page.getByTestId("permission-channels.mention_all");
  await takeFromRole(page, "member", "channels.mention_all");
  await openRole(page, "guest");
  await expect(mention).toBeDisabled();
  await expect(page.getByTestId("permission-channels.mention_all-lock")).toHaveAttribute(
    "data-lock",
    "membersMayMentionChannel",
  );
  await allowRole(page, "member", "channels.mention_all");
  await openRole(page, "guest");
  await expect(mention).toBeEnabled();
  await expect(page.getByTestId("permission-channels.mention_all-lock")).toHaveCount(0);
});

test("a member who may invite sees an invitation as a guest, but only owners and admins send it again", async ({
  page,
  newSession,
  guard,
}) => {
  const ben = newPerson();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const shared = await createChannel(page, space, "shared");
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await allowRole(page, "member", "members.invite");

  // A search for channels that fails keeps what is selected, and says so next to it.
  const gil = newPerson();
  await openView(page, "invitations");
  await page.getByTestId("invite-role").selectOption("guest");
  await page.getByTestId("guest-channel-search").fill(shared.name);
  const sharedOption = page.locator(`[data-testid="guest-channel-option"][data-name=${JSON.stringify(shared.name)}]`);
  await sharedOption.click();
  await expect(sharedOption).toBeChecked();
  const directory = /\/api\/v1\/spaces\/[^/]+\/channels\?/;
  guard.allowStatus(400, /\/channels$/);
  await page.route(directory, (route) => route.fulfill(apiError(400, "invalid_request")));
  await page.getByTestId("guest-channel-search").fill("niemand-heisst-so");
  await expect(page.getByTestId("guest-channels-error")).toBeVisible();
  await expect(sharedOption).toBeChecked();
  await page.unroute(directory);
  await page.reload();
  await expect(page.getByTestId("invite-email")).toBeVisible();

  // Anna invites Gil as a guest and may send the invitation again.
  await inviteGuestByEmail(page, gil.email, [shared.name]);
  await expect(invitationRow(page, gil.email).getByTestId("invitation-resend")).toBeVisible();

  // Ben, who may invite members, sees the invitation as one for a guest, without the button to send it again.
  await bensPage.reload();
  await openView(bensPage, "invitations");
  await expect(invitationRow(bensPage, gil.email).getByTestId("guest-mark")).toBeVisible();
  await expect(invitationRow(bensPage, gil.email).getByTestId("invitation-revoke")).toBeVisible();
  await expect(invitationRow(bensPage, gil.email).getByTestId("invitation-resend")).toHaveCount(0);

  // Ben, made an admin, starts an invitation as a guest. Made a member again before he sends it, he is told that
  // nothing went out, instead of the form inviting a member without a word; the next attempt invites a member.
  const spaceId = (await mainChannel(page, space)).spaceId;
  const bensId = await ownMemberId(bensPage, space);
  await call(page, "PATCH", `/api/v1/spaces/${spaceId}/members/${bensId}`, { role: "admin" });
  await expect(bensPage.getByTestId("invite-role")).toBeVisible();
  const kim = newPerson();
  await bensPage.getByTestId("invite-email").fill(kim.email);
  await bensPage.getByTestId("invite-role").selectOption("guest");
  await bensPage.getByTestId("guest-channel-search").fill(shared.name);
  const bensOption = bensPage.locator(`[data-testid="guest-channel-option"][data-name=${JSON.stringify(shared.name)}]`);
  await bensOption.click();
  await expect(bensOption).toBeChecked();
  await call(page, "PATCH", `/api/v1/spaces/${spaceId}/members/${bensId}`, { role: "member" });
  await expect(bensPage.getByTestId("invite-role")).toHaveCount(0);
  await bensPage.getByTestId("invite-email-submit").click();
  await expect(bensPage.getByTestId("invite-guests-lost")).toBeVisible();
  await expect(bensPage.getByTestId("toast-invitation-sent")).toHaveCount(0);
  await expect(invitationRow(bensPage, kim.email)).toHaveCount(0);
  await bensPage.getByTestId("invite-email-submit").click();
  await expect(bensPage.getByTestId("toast-invitation-sent")).toContainText(kim.email);
  await expect(bensPage.getByTestId("invite-guests-lost")).toHaveCount(0);
  await expect(invitationRow(bensPage, kim.email)).not.toHaveAttribute("data-role", "guest");
});

test("what was filled in for a guest invites no member when the permissions change meanwhile", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const ben = `/api/v1/spaces/${main.spaceId}/members/${await ownMemberId(bensPage, space)}`;
  const roles = `/api/v1/spaces/${main.spaceId}/roles`;
  const project = await createChannel(page, space, "project");
  await joinChannel(bensPage, space, project);
  await allowRole(page, "member", "members.invite");
  const host = await call<{ id: string; etag: string }>(page, "POST", roles, {
    name: "Empfang",
    permissions: ["guests.manage"],
  });
  const form = bensPage.getByTestId("email-invitation-form");
  const channel = bensPage.locator('[data-testid="guest-channel-option"][data-name="project"]');
  const until = "2099-01-31";

  // Ben may invite members, and then only guests: what he has typed stays, and the form asks for channels.
  await openView(bensPage, "invitations");
  const kim = newPerson();
  await bensPage.getByTestId("invite-email").fill(kim.email);
  await expect(form).toHaveAttribute("data-role", "member");
  await call(page, "PATCH", ben, { roleId: host.id });
  await expect(form).toHaveAttribute("data-role", "guest");
  await expect(bensPage.getByTestId("invite-role")).toHaveCount(0);
  await channel.click();
  await bensPage.getByTestId("invite-guest-until").fill(until);

  // An owner lets him invite members as well: the form stays with the guest and everything about them.
  const both = await call<{ etag: string }>(
    page,
    "PATCH",
    `${roles}/${host.id}`,
    { permissions: ["guests.manage", "members.invite"] },
    host.etag,
  );
  await expect(bensPage.getByTestId("invite-role")).toHaveValue("guest");
  await expect(channel).toBeChecked();
  await expect(bensPage.getByTestId("invite-guest-until")).toHaveValue(until);
  const listed = followReads(bensPage, INVITATION_LIST_PATH);
  await bensPage.getByTestId("invite-email-submit").click();
  await expect(bensPage.getByTestId("toast-invitation-sent")).toContainText(kim.email);
  await expect(invitationRow(bensPage, kim.email).getByTestId("guest-mark")).toBeVisible();
  await expect(form).toHaveAttribute("data-role", "member");

  // The list loads again twice, after the answer and with the event. It needs the permission that goes next: a reload
  // that is still on its way would get a 403.
  await listed(2);

  // Back to guests alone, and then a plain member, who invites members here: he is told before anything goes out.
  await call(page, "PATCH", `${roles}/${host.id}`, { permissions: ["guests.manage"] }, both.etag);
  await expect(form).toHaveAttribute("data-role", "guest");
  const lee = newPerson();
  await bensPage.getByTestId("invite-email").fill(lee.email);
  await channel.click();
  await call(page, "PATCH", ben, { role: "member" });
  await expect(form).toHaveAttribute("data-role", "member");
  await bensPage.getByTestId("invite-email-submit").click();
  await expect(bensPage.getByTestId("invite-guests-lost")).toBeVisible();
  await expect(invitationRow(bensPage, lee.email)).toHaveCount(0);
  await bensPage.getByTestId("invite-email-submit").click();
  await expect(bensPage.getByTestId("toast-invitation-sent").filter({ hasText: lee.email })).toBeVisible();
  await expect(invitationRow(bensPage, lee.email)).not.toHaveAttribute("data-role", "guest");
});

test("whoever manages guests puts one into a public channel they are not in, and nobody else", async ({
  page,
  newSession,
  guard,
}) => {
  // Gil loses the main channel when he becomes a guest.
  guard.allowLosingAccess();
  test.slow();
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const gil = newPerson();
  const gilsPage = await newSession();
  await signUp(gilsPage, gil);
  await addMember(page, gilsPage, space);
  await openView(gilsPage, "members");
  const project = await createChannel(page, space, "project");
  const members = `/api/v1/spaces/${main.spaceId}/members`;
  await call(page, "PATCH", `${members}/${await ownMemberId(gilsPage, space)}`, { role: "guest" });
  const cleo = newPerson();
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);

  // As a plain member, Ben has no menu in a channel he is not in.
  await bensPage.goto(`/s/${space.slug}/c/${project.id}`);
  await expect(bensPage.getByTestId("conversation-name")).toHaveText("project");
  await expect(bensPage.getByTestId("conversation-menu")).toHaveCount(0);
  const host = await call<{ id: string }>(page, "POST", `/api/v1/spaces/${main.spaceId}/roles`, {
    name: "Empfang",
    permissions: ["guests.manage"],
  });
  await call(page, "PATCH", `${members}/${await ownMemberId(bensPage, space)}`, { roleId: host.id });
  await openChannelMembers(bensPage);
  await bensPage.getByTestId("channel-members-add").click();
  await expect(bensPage.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(bensPage.getByTestId("add-channel-groups")).toHaveCount(0);
  await expect(memberOption(bensPage, cleo)).toBeDisabled();
  await expect(memberOption(bensPage, ben)).toHaveCount(0);
  await memberOption(bensPage, gil).click();
  await bensPage.getByTestId("add-channel-members-submit").click();
  await expect(channelMemberRow(bensPage, gil)).toBeVisible();
  await expect(conversationLink(gilsPage, "project")).toBeVisible();
});

test("a member made a guest sees at once only whom they share a channel with, and everybody again as a member", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  test.slow();
  const anna = newPerson();
  const ben = newPerson();
  const cleo = newPerson();

  // Anna's Space has the main channel and "shared", which Ben joins; Cleo is only in the main channel.
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const shared = await createChannel(page, space, "shared");
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await joinChannel(bensPage, space, shared);
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);

  // Ben has the member list open and sees everybody.
  await openView(bensPage, "members");
  await expect(bensPage.getByTestId("member-list")).toHaveAttribute("data-complete", "true");
  await expect(memberRow(bensPage, cleo)).toBeVisible();

  // Anna makes him a guest, which she confirms first.
  await openView(page, "members");
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "guest").click();
  await confirmAlert(page);
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "guest");

  // Without a reload, his list loses Cleo, with whom he shares no channel any more, and his sidebar the main channel.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "guest");
  await expect(memberRow(bensPage, cleo)).toHaveCount(0);
  await expect(memberRow(bensPage, anna)).toBeVisible();
  await expect(conversationLink(bensPage, main.name)).toHaveCount(0);
  await expect(conversationLink(bensPage, shared.name)).toBeVisible();

  // Made a member again, he is back in the main channel and sees everybody.
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "member").click();
  await expect(memberRow(page, ben).getByTestId("member-role")).toHaveAttribute("data-role", "member");
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await expect(memberRow(bensPage, cleo)).toBeVisible();
  await expect(conversationLink(bensPage, main.name)).toBeVisible();
});
