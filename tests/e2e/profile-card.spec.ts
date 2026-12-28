import type { Locator, Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility.ts";
import { addMember, apiError, createSpace, memberRow, openProfile, openView, signUp } from "./support/app.ts";
import {
  call,
  channelMemberRow,
  createChannel,
  expectConversation,
  joinChannel,
  mainChannel,
  messageAt,
  openChannelMembers,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  setMemberStatus,
  spaceWithTwo,
} from "./support/chat.ts";
import { type ComposerMode, chooseComposer, expectField, expectFieldMode } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { addToGroup, createGroup, groupRow } from "./support/groups.ts";
import { inHistory, mainInput, openThread, react, reaction, switcherItem, threadInput } from "./support/interaction.ts";
import { changeAccount, closeProfileCard, expectProfileCard, profileCard, setOwnCard } from "./support/profile.ts";
import { newPerson } from "./support/sign-in.ts";

// The profile card behind every name and picture (docs/specification.md 3.3).

const CARD = '[data-testid="profile-card"]';

// The clock of whoever reads the cards, from which theirs say how far away somebody is; a runner's own may be another.
test.use({ timezoneId: "Europe/Berlin" });

/** The button in the text of a message that names this member. */
function mention(message: Locator, memberId: string): Locator {
  return message.locator(`button[data-testid="mention"][data-profile-of="${memberId}"]`);
}

/** Takes a member out of the space, as an admin would do in another tab. */
async function removeMember(page: Page, spaceId: string, memberId: string): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${spaceId}/members/${memberId}`);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`a message, a mention and the member list open the same card of a person (${colorScheme})`, async ({
    page,
    newSession,
  }) => {
    test.slow();
    const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
    await page.emulateMedia({ colorScheme });
    const annasId = await ownMemberId(page, space);
    const bensId = await ownMemberId(bensPage, space);
    await setOwnCard(bensPage, main.spaceId, bensId, { title: "Design, Team Apollo", phone: "+49 170 1234567" });
    await changeAccount(page, { timeZone: "Europe/Berlin" });
    await changeAccount(bensPage, { timeZone: "Asia/Kolkata" });
    await postMessages(bensPage, main, ["Guten Morgen"]);
    await postMessages(page, main, [`Morgen, <@${bensId}>`]);
    await page.reload();

    /** Everything Ben's card says to Anna, from wherever it opened. */
    const expectBensCard = async () => {
      const card = await expectProfileCard(page, bensId);
      await expect(card.getByTestId("profile-card-name")).toHaveText(ben.name);
      await expect(card.getByTestId("profile-title")).toHaveText("Design, Team Apollo");
      await expect(card.getByTestId("member-role")).toHaveAttribute("data-role", "member");
      await expect(card.getByTestId("profile-local-time")).toHaveText(
        /^\d{2}:\d{2}, dir [34] Stunden 30 Minuten voraus$/,
      );
      await expect(card.getByTestId("profile-email")).toContainText(ben.email);
      await expect(card.getByTestId("profile-phone")).toContainText("+49 170 1234567");
      await expect(card.getByTestId("profile-member-since")).toBeVisible();
      await expectAccessible(page, CARD);
      return card;
    };

    // With the mouse, from the name above a message. The card takes focus and gives it back.
    const message = inHistory(page, 1);
    const name = message.getByTestId("message-author");
    await expect(name).toHaveAccessibleName(`Profil von ${ben.name} anzeigen`);
    await name.click();
    await expect(await expectBensCard()).toBeFocused();
    await closeProfileCard(page);
    await expect(name).toBeFocused();

    // The picture opens the same card but is no stop of its own for the keyboard: the name is the only one.
    const picture = message.getByTestId("open-profile-picture");
    await expect(picture).toHaveAttribute("tabindex", "-1");
    await picture.click();
    await expectBensCard();
    await closeProfileCard(page);
    await expect(picture).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(name).toBeFocused();

    // With the keyboard, from the mention in a text.
    const named = mention(messageAt(page, 2), bensId);
    await named.focus();
    await page.keyboard.press("Enter");
    await expectBensCard();
    await closeProfileCard(page);
    await expect(named).toBeFocused();

    // A click elsewhere closes it, and another on the name as well.
    await name.click();
    await expectProfileCard(page, bensId);
    await name.click();
    await expect(profileCard(page)).toHaveCount(0);

    // From the member list, which the card does not lead to again.
    await openView(page, "members");
    const listed = memberRow(page, ben).getByTestId("member-name");
    await listed.focus();
    await page.keyboard.press("Space");
    const card = await expectBensCard();
    await expect(card.getByTestId("profile-message")).toBeVisible();
    await expect(card.getByTestId("profile-mention")).toHaveCount(0);
    await expect(card.getByTestId("profile-manage")).toHaveCount(0);
    await closeProfileCard(page);
    await expect(listed).toBeFocused();

    // One's own card says no difference to oneself and leads to the form instead.
    await memberRow(page, anna).getByTestId("member-name").click();
    const own = await expectProfileCard(page, annasId);
    await expect(own.getByTestId("profile-local-time")).toHaveText(/^\d{2}:\d{2}$/);
    await expect(own.getByTestId("profile-message")).toHaveCount(0);
    await expectAccessible(page, CARD);
    await own.getByTestId("profile-edit").click();
    await expect(profileCard(page)).toHaveCount(0);
    await expect(page.getByTestId("display-name-dialog")).toBeVisible();
    await expect(page.getByTestId("display-name-input")).toBeFocused();
  });
}

for (const mode of ["rich", "markdown"] as const satisfies ComposerMode[]) {
  test(`"Message" opens the direct message and "Mention" writes the name where one is writing (${mode})`, async ({
    page,
    newSession,
  }) => {
    test.slow();
    const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
    const bensId = await ownMemberId(bensPage, space);
    await chooseComposer(page, mode);
    await postMessages(bensPage, main, ["Wer kommt mit?"]);
    await page.reload();
    await expectFieldMode(mainInput(page));
    const message = inHistory(page, 1);

    // The name goes behind what is there already, and the person goes on writing.
    await mainInput(page).fill("Ich nehme");
    await message.getByTestId("message-author").click();
    await (await expectProfileCard(page, bensId)).getByTestId("profile-mention").click();
    await expect(profileCard(page)).toHaveCount(0);
    await expect(mainInput(page)).toBeFocused();
    await page.keyboard.type("mit");
    await expectField(mainInput(page)).toHaveValue(`Ich nehme @${ben.name} mit`);
    await mainInput(page).press("Enter");
    await expect(mention(messageAt(page, 2), bensId)).toHaveText(`@${ben.name}`);

    // In a thread it goes into the reply, not into the composer of the channel.
    await openThread(page, message);
    await page.getByTestId("thread").getByTestId("message-author").first().click();
    await (await expectProfileCard(page, bensId)).getByTestId("profile-mention").click();
    await expect(threadInput(page)).toBeFocused();
    await expectField(threadInput(page)).toHaveValue(`@${ben.name} `);
    await expectField(mainInput(page)).toHaveValue("");
    await threadInput(page).fill("");

    // Out of a dialog, which closes along with the card.
    await openChannelMembers(page);
    await channelMemberRow(page, ben).getByTestId("channel-member-name").click();
    await (await expectProfileCard(page, bensId)).getByTestId("profile-mention").click();
    await expect(page.getByTestId("channel-members")).toHaveCount(0);
    await expect(mainInput(page)).toBeFocused();
    await expectField(mainInput(page)).toHaveValue(`@${ben.name} `);
    await mainInput(page).fill("");

    // From the people of a reaction into the direct message, ready to write.
    await react(bensPage, messageAt(bensPage, 1), "konfetti", "🎉");
    await expect(reaction(message, "🎉")).toBeVisible();
    await openMessageMenu(page, message);
    await page.getByTestId("message-show-reactions").click();
    await page.getByTestId("reaction-member").getByTestId("reaction-member-name").click();
    const card = await expectProfileCard(page, bensId);
    await card.getByTestId("profile-message").click();
    await expectConversation(page, ben.name);
    await expect(profileCard(page)).toHaveCount(0);
    await expect(page.getByTestId("reactions-dialog")).toHaveCount(0);
    await expect(mainInput(page)).toBeFocused();

    // The header of the direct message opens it as well, and leads whoever manages members to the list.
    await page.getByTestId("conversation-name").click();
    await (await expectProfileCard(page, bensId)).getByTestId("profile-manage").click();
    await expect(memberRow(page, ben)).toBeVisible();
    await expect(profileCard(page)).toHaveCount(0);
  });
}

test("title, phone and local time are one's own to give and to keep", async ({ page, newSession, context }) => {
  test.slow();
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await postMessages(bensPage, main, ["Hallo"]);
  await openDirect(page, space, [bensId]);

  // Ben gets to the form from his own card. Too long is said at the field, and nothing is sent.
  await messageAt(bensPage, 1).getByTestId("message-author").click();
  await (await expectProfileCard(bensPage, bensId)).getByTestId("profile-edit").click();
  const dialog = bensPage.getByTestId("display-name-dialog");
  await dialog.getByTestId("display-name-input").fill("Benni");
  await dialog.getByTestId("member-title-input").fill("x".repeat(101));
  await dialog.getByTestId("member-phone-input").fill("Durchwahl 42");
  await dialog.getByTestId("display-name-submit").click();
  await expect(dialog.getByTestId("member-title-input-error")).toHaveAttribute("data-code", "too_long");
  await dialog.getByTestId("member-title-input").fill("Design, Team Apollo");
  await dialog.getByTestId("display-name-submit").click();
  await expect(bensPage.getByTestId("toast-display-name-saved")).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // Anna sees both, and next to the name of this Space that of the account. She copies the address.
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  const author = messageAt(page, 1).getByTestId("message-author");
  await expect(author).toHaveText("Benni");
  await author.click();
  const card = await expectProfileCard(page, bensId);
  await expect(card.getByTestId("profile-account-name")).toContainText(ben.name);
  await expect(card.getByTestId("profile-title")).toHaveText("Design, Team Apollo");
  await expect(card.getByTestId("profile-phone")).toContainText("Durchwahl 42");
  await expect(card.getByTestId("profile-local-time")).toBeVisible();
  await card.getByTestId("profile-copy-email").click();
  await expect(page.getByTestId("toast-email-copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ben.email);
  await closeProfileCard(page);

  // Ben keeps his local time to himself: the card has none, and neither does the API.
  await openProfile(bensPage);
  const local = bensPage.getByTestId("profile-show-local-time");
  await expect(local).toBeChecked();
  await local.click();
  await expect(local).not.toBeChecked();
  await bensPage.getByTestId("profile-save").click();
  await expect(bensPage.getByTestId("toast-profile-saved")).toBeVisible();
  await author.click();
  await expect((await expectProfileCard(page, bensId)).getByTestId("profile-local-time")).toHaveCount(0);
  const member = await call<Record<string, unknown>>(page, "GET", `/api/v1/spaces/${main.spaceId}/members/${bensId}`);
  expect(member).not.toHaveProperty("timeZone");
});

test("whoever is deactivated or gone has a card without a way to reach them", async ({ page, newSession }) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await setOwnCard(bensPage, main.spaceId, bensId, { title: "Design", phone: "42" });
  await postMessages(bensPage, main, ["Bis bald"]);
  await bensPage.close();
  const author = messageAt(page, 1).getByTestId("message-author");

  await setMemberStatus(page, space, bensId, "deactivated");
  await author.click();
  let card = await expectProfileCard(page, bensId);
  await expect(card.getByTestId("profile-inactive")).toHaveAttribute("data-status", "deactivated");
  await expect(card.getByTestId("profile-title")).toHaveText("Design");
  await expect(card.getByTestId("profile-local-time")).toHaveCount(0);
  await expect(card.getByTestId("profile-message")).toHaveCount(0);
  await expect(card.getByTestId("profile-mention")).toHaveCount(0);
  await expect(card.getByTestId("profile-manage")).toBeVisible();
  await expectAccessible(page, CARD);
  await closeProfileCard(page);

  // Of a former member only the name is left, and that they are gone.
  await removeMember(page, main.spaceId, bensId);
  await author.click();
  card = await expectProfileCard(page, bensId);
  await expect(card.getByTestId("profile-card-name")).toHaveText(ben.name);
  await expect(card.getByTestId("profile-inactive")).toHaveAttribute("data-status", "removed");
  for (const fact of ["title", "email", "phone", "local-time", "member-since", "actions"]) {
    await expect(card.getByTestId(`profile-${fact}`)).toHaveCount(0);
  }
  await expectAccessible(page, CARD);
});

test("a role of the Space stands on the card by the name the Space gave it", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await postMessages(bensPage, main, ["Guten Morgen"]);
  // As long as a name can be: it has to fit onto the card.
  const name = "Redaktion und Moderation der Community".padEnd(40, "!");
  const inSpace = `/api/v1/spaces/${main.spaceId}`;
  const role = await call<{ id: string }>(page, "POST", `${inSpace}/roles`, { name, permissions: ["members.invite"] });
  await call(page, "PATCH", `${inSpace}/members/${bensId}`, { roleId: role.id });
  const author = messageAt(page, 1).getByTestId("message-author");
  await author.click();
  const card = await expectProfileCard(page, bensId);
  const badge = card.getByTestId("member-role");
  await expect(badge).toHaveText(name);
  // All of it, where the lists cut it off.
  expect(await badge.getByText(name).evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(badge).toHaveAttribute("data-role", "member");
  expect(await card.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expectAccessible(page, CARD);
  await closeProfileCard(page);

  // Without it, Ben is a member like any other.
  await call(page, "PATCH", `${inSpace}/members/${bensId}`, { role: "member" });
  await author.click();
  await expectProfileCard(page, bensId);
  await expect(badge).toHaveText("Mitglied");
});

test("whoever manages members by a role of the Space finds the way there, as far as the role reaches", async ({
  page,
  newSession,
}) => {
  test.slow();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const cleo = newPerson();
  const cleosPage = await newSession();
  await signUp(cleosPage, cleo);
  await addMember(page, cleosPage, space);
  const inSpace = `/api/v1/spaces/${main.spaceId}`;
  /** Makes a role of the Space and gives it to a member. */
  const giveNewRole = async (memberId: string, name: string, permissions: string[]) => {
    const role = await call<{ id: string }>(page, "POST", `${inSpace}/roles`, { name, permissions });
    await call(page, "PATCH", `${inSpace}/members/${memberId}`, { roleId: role.id });
  };
  const annasId = await ownMemberId(page, space);
  const cleosId = await ownMemberId(cleosPage, space);
  await giveNewRole(await ownMemberId(bensPage, space), "Verwaltung", ["members.manage", "channels.create"]);
  await giveNewRole(cleosId, "Support", ["channels.create"]);
  await postMessages(page, main, ["Guten Morgen"]);
  await postMessages(cleosPage, main, ["Morgen"]);
  await bensPage.reload();

  const manage = profileCard(bensPage).getByTestId("profile-manage");
  await messageAt(bensPage, 1).getByTestId("message-author").click();
  await expectProfileCard(bensPage, annasId);
  await expect(manage).toHaveCount(0);
  await closeProfileCard(bensPage);
  await messageAt(bensPage, 2).getByTestId("message-author").click();
  await expectProfileCard(bensPage, cleosId);
  await expect(manage).toBeVisible();
  await closeProfileCard(bensPage);

  // A role that allows more than Ben's own is beyond him, and so is whoever has it.
  await giveNewRole(cleosId, "Technik", ["integrations.manage"]);
  const roles = bensPage.waitForResponse((response) => response.url().endsWith(`${inSpace}/roles`) && response.ok());
  await messageAt(bensPage, 2).getByTestId("message-author").click();
  await expect((await expectProfileCard(bensPage, cleosId)).getByTestId("member-role")).toHaveText("Technik");
  await roles;
  await expect(manage).toHaveCount(0);
});

test("a bot and somebody of another space have a card with what is known of them", async ({ page, newSession }) => {
  test.slow();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const channel = await createChannel(page, space, "launch");
  const main = await mainChannel(page, space);
  const webhook = await call<{ url: string; bot: { id: string } }>(
    page,
    "POST",
    `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/webhooks`,
    { bot: { name: "Deploy", description: "Meldet, was ausgeliefert wurde" } },
  );
  expect((await page.request.post(webhook.url, { data: { text: "Version 2 ist da" } })).ok()).toBe(true);

  // A bot: its mark, no address, no time, and it can be mentioned.
  await openConversation(page, main.name);
  await messageAt(page, 1).getByTestId("message-author").click();
  let card = profileCard(page);
  await expect(card.getByTestId("profile-card-content")).toHaveAttribute("data-loaded", "true");
  await expect(card.getByTestId("profile-card-name")).toHaveText("Deploy");
  await expect(card.getByTestId("bot-badge")).toBeVisible();
  for (const fact of ["email", "phone", "local-time", "manage"]) {
    await expect(card.getByTestId(`profile-${fact}`)).toHaveCount(0);
  }
  await expect(card.getByTestId("profile-mention")).toBeVisible();
  await expectAccessible(page, CARD);
  await closeProfileCard(page);

  // Somebody of another space: the name of their space, and nothing they say about themselves over there.
  const invitation = await call<{ url: string }>(
    page,
    "POST",
    `/api/v1/spaces/${main.spaceId}/conversations/${channel.id}/channel-invitations`,
  );
  const cleosPage = await newSession();
  const cleo = newPerson();
  await signUp(cleosPage, cleo);
  const other = await createSpace(cleosPage);
  const cleosMain = await mainChannel(cleosPage, other);
  await setOwnCard(cleosPage, cleosMain.spaceId, await ownMemberId(cleosPage, other), { title: "Einkauf", phone: "7" });
  await cleosPage.goto(invitation.url);
  await cleosPage.getByTestId("channel-invitation-name").fill("with-acme");
  await cleosPage.getByTestId("channel-invitation-accept").click();
  await expectConversation(cleosPage, "with-acme");
  await cleosPage.getByTestId("composer-input").fill("Hallo von drüben");
  await cleosPage.getByTestId("composer-input").press("Enter");
  await openConversation(page, channel.name);
  await expect(messageAt(page, 1)).toContainText("Hallo von drüben");
  await messageAt(page, 1).getByTestId("message-author").click();
  card = profileCard(page);
  await expect(card.getByTestId("profile-card-content")).toHaveAttribute("data-loaded", "true");
  await expect(card.getByTestId("profile-card-name")).toHaveText(cleo.name);
  await expect(card.getByTestId("external-mark")).toHaveAttribute("data-space", other.name);
  for (const fact of ["title", "email", "phone", "local-time", "member-since", "status", "manage"]) {
    await expect(card.getByTestId(`profile-${fact}`)).toHaveCount(0);
  }
  await expect(card.getByTestId("profile-message")).toBeVisible();
  await expectAccessible(page, CARD);
});

for (const mode of ["rich", "markdown"] as const satisfies ComposerMode[]) {
  test(`"Mention" goes behind a draft from before that nobody has been in yet (${mode})`, async ({
    page,
    newSession,
  }) => {
    const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
    const bensId = await ownMemberId(bensPage, space);
    await chooseComposer(page, mode);
    await postMessages(bensPage, main, ["Wer kommt mit?"]);
    await page.reload();
    await expectFieldMode(mainInput(page));
    await mainInput(page).fill("Hallo");
    await page.reload();
    await expectFieldMode(mainInput(page));
    await expectField(mainInput(page)).toHaveValue("Hallo");

    await inHistory(page, 1).getByTestId("message-author").click();
    await (await expectProfileCard(page, bensId)).getByTestId("profile-mention").click();
    await expectField(mainInput(page)).toHaveValue(`Hallo @${ben.name} `);

    // The composer has the focus already, as after switching here by keyboard: nobody has put the caret anywhere yet.
    await mainInput(page).fill("Hallo");
    await openView(page, "members");
    await page.reload();
    await expect(page.getByTestId("members")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByTestId("switcher-input").fill(main.name);
    await expect(switcherItem(page, "conversation", main.name)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expectConversation(page, main.name);
    await expect(mainInput(page)).toBeFocused();
    await expectField(mainInput(page)).toHaveValue("Hallo");
    await inHistory(page, 1).getByTestId("message-author").click();
    await (await expectProfileCard(page, bensId)).getByTestId("profile-mention").click();
    await expectField(mainInput(page)).toHaveValue(`Hallo @${ben.name} `);
  });
}

test("the card says at once whose it is, and what does not load can be asked for again", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await postMessages(bensPage, main, ["Hallo"]);
  const path = `/api/v1/spaces/${main.spaceId}/members/${bensId}`;
  let answer: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(`**${path}`, async (route) => {
    await asked;
    await route.fulfill(apiError(500, "internal"));
  });
  guard.allowStatus(500, path);

  // Name and mention are there before the server has answered.
  await messageAt(page, 1).getByTestId("message-author").click();
  const card = profileCard(page);
  await expect(card.getByTestId("profile-pending")).toBeVisible();
  await expect(card.getByTestId("profile-card-name")).toHaveText(ben.name);
  await expect(card.getByTestId("profile-mention")).toBeVisible();
  await expect(card.getByTestId("profile-email")).toHaveCount(0);
  answer();
  await expect(card.getByTestId("profile-card-error")).toContainText("e2e-internal", { timeout: 15_000 });
  await expect(card.getByTestId("profile-card-name")).toHaveText(ben.name);
  await expectAccessible(page, CARD);

  await page.unroute(`**${path}`);
  // The button goes while the member loads; the focus stays on the card.
  await card.getByTestId("profile-retry").focus();
  await page.keyboard.press("Enter");
  await expect((await expectProfileCard(page, bensId)).getByTestId("profile-email")).toContainText(ben.email);
  await expect(card.getByTestId("profile-card-error")).toHaveCount(0);
  await expect.poll(() => card.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await closeProfileCard(page);

  // Whoever the reader does not see any more, as a guest without a common conversation: what was known goes.
  await page.route(`**${path}`, (route) => route.fulfill(apiError(404, "not_found")));
  guard.allowStatus(404, path);
  await messageAt(page, 1).getByTestId("message-author").click();
  await expect(card.getByTestId("profile-hidden")).toBeVisible();
  for (const fact of ["title", "email", "phone", "local-time", "member-since", "actions"]) {
    await expect(card.getByTestId(`profile-${fact}`)).toHaveCount(0);
  }
});

test("a forwarded message and a user group open the card; a preview and a link do not", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  await postMessages(bensPage, main, ["Der Plan steht"]);
  await postMessages(page, main, [`Siehe [die Frage von <@${bensId}>](https://example.com/plan)`]);

  // The name in a link is part of the link.
  const link = messageAt(page, 2).getByRole("link", { name: ben.name });
  await expect(link).toBeVisible();
  await expect(link.getByRole("button")).toHaveCount(0);

  // The preview shows what goes out; the message that arrives has a card behind its author.
  await openMessageMenu(page, messageAt(page, 1));
  await page.getByTestId("message-forward").click();
  const dialog = page.getByTestId("forward-dialog");
  await dialog.locator(`[data-testid="forward-target"][data-name=${JSON.stringify(main.name)}]`).click();
  await expect(dialog.getByTestId("forward-preview").getByTestId("forwarded-author")).toHaveText(ben.name);
  await expect(dialog.getByTestId("forward-preview").getByRole("button")).toHaveCount(0);
  await dialog.getByTestId("forward-send").click();
  await expect(dialog).toBeHidden();
  await messageAt(page, 3).getByTestId("forwarded-author").click();
  await expectProfileCard(page, bensId);
  await closeProfileCard(page);

  const group = await createGroup(page, main.spaceId, "planung", "Planung");
  await addToGroup(page, group, bensId);
  await openView(page, "groups");
  await groupRow(page, "planung").getByTestId("group-members-open").click();
  await page.getByTestId("group-member-name").click();
  await expect((await expectProfileCard(page, bensId)).getByTestId("profile-card-name")).toHaveText(ben.name);
  await closeProfileCard(page);
  await expect(page.getByTestId("group-members-dialog")).toBeVisible();
});
