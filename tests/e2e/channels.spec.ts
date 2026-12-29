import type { Page, Request, Route } from "@playwright/test";
import {
  addMember,
  apiError,
  cancelAlert,
  confirmAlert,
  confirmBeforeStepBack,
  conversationUrl,
  createSpace,
  errorToast,
  expectInSpace,
  holdResponses,
  muteEvents,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import {
  addToChannel,
  bodyAt,
  call,
  changeChannel,
  channelMemberRow,
  channelRow,
  conversationExists,
  conversationLink,
  conversationName,
  createChannel,
  createChannelInDialog,
  expectChannelTab,
  expectConversation,
  joinChannel,
  mainChannel,
  memberOption,
  messageAt,
  openChannelInfo,
  openChannelMembers,
  openChannelMenu,
  openChannelSettings,
  openChannelTab,
  openConversation,
  openDirect,
  openMessageMenu,
  ownMemberId,
  postMessages,
  removeFromChannel,
  saveChannelSettings,
  sendMessage,
  setMemberStatus,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// The public channels of a space, the person's own conversations there, and a single conversation.
const CHANNEL_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/channels$/;
const CONVERSATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations$/;
const CONVERSATION_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+$/;
// The person's read state in a conversation.
const READ_STATE_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/read-state$/;
// Server and page pass on what a whole space hears at the same moment spread over a few seconds (specification 5.8):
// waiting for it takes longer than usual.
const SPREAD_TIMEOUT = { timeout: 15_000 };
// A person's membership in a conversation, and the members of a space.
const CHANNEL_MEMBER_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/members\/[^/]+$/;
const SPACE_MEMBERS_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
// The account's unread counts per space.
const UNREAD_PATH = "/api/v1/account/unread";

/**
 * The menu in the header of a direct message: it becomes a favorite there, a link can be added, and it goes into a group;
 * nothing is managed, left or deleted.
 */
async function expectDirectMenu(page: Page): Promise<void> {
  await page.getByTestId("conversation-menu").click();
  await expect(page.getByTestId("conversation-menu-content").getByRole("menuitem")).toHaveCount(3);
  await expect(page.getByTestId("conversation-menu-favorite")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-add-link")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-group")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);
}

/** The names of the channels under "Browse channels", in their order there. */
async function shownChannels(page: Page): Promise<(string | null)[]> {
  return page.getByTestId("channel-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-name")));
}

/** Under "Browse channels", waits until the list for this search is in place. */
async function expectSearch(page: Page, query: string): Promise<void> {
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-query", query);
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-stale", "false");
}

test('a new public channel shows up in the sidebar and immediately under "Browse channels" for others', async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  // The main channel has no topic: its header names the members alone, without the dot.
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await expect(page.getByTestId("conversation-meta-separator")).toHaveCount(0);
  // Ben browses: so far there is only the main channel, which he belongs to.
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(1);
  await expect(channelRow(bensPage, main.name)).toHaveAttribute("data-joined", "true");
  await expect(channelRow(bensPage, main.name).getByTestId("channel-open")).toBeVisible();

  const id = unique();
  const name = `entwurf-${id}`;
  await page.getByTestId("create-channel").click();
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await page.getByTestId("channel-name-input").fill(name);
  await page.getByTestId("channel-topic-input").fill("  Alles zum Entwurf  ");
  await page.getByTestId("channel-description-input").fill("Hier besprechen wir Entwürfe.\nMit Bildern.\n\n");
  const sent = page.waitForRequest((request) => request.method() === "POST");
  await page.getByTestId("create-channel-submit").click();
  // What is sent is what the server stores: without surrounding whitespace.
  expect((await sent).postDataJSON()).toEqual({
    name,
    private: false,
    topic: "Alles zum Entwurf",
    description: "Hier besprechen wir Entwürfe.\nMit Bildern.",
  });

  // Then the new channel opens.
  await expectConversation(page, name);
  await expect(page.getByTestId("toast-channel-created")).toContainText(name);
  await expect(page.getByTestId("create-channel-dialog")).toBeHidden();
  await expect(page).toHaveURL(conversationUrl(space.slug));
  await expect(conversationLink(page, name)).toHaveAttribute("aria-current", "page");
  await expect(conversationLink(page, name)).toHaveAttribute("data-kind", "public");
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "public");
  await expect(page.getByTestId("conversation-topic")).toHaveText("Alles zum Entwurf");
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");
  // "1 Mitglied · Alles zum Entwurf": the dot only separates the two for the eye, screen readers skip it.
  await expect(page.getByTestId("conversation-meta")).toHaveText("1 Mitglied·Alles zum Entwurf");
  await expect(page.getByTestId("conversation-meta-separator")).toHaveAttribute("aria-hidden", "true");
  await sendMessage(page, "Willkommen im neuen Channel");
  // Its start says who created it and when: today, so without the year.
  await expect(page.getByTestId("history-start")).toBeVisible();
  await expect(page.getByTestId("history-created")).toHaveText(
    new RegExp(`^#${name} wurde am \\d{1,2}\\. \\p{L}+ von ${anna.name} angelegt\\.$`, "u"),
  );

  // For Ben it appears in the list without a reload, but not in the sidebar: he does not belong to it.
  const row = channelRow(bensPage, name);
  await expect(row).toHaveAttribute("data-joined", "false");
  await expect(row).toHaveAttribute("data-archived", "false");
  await expect(row.getByTestId("channel-row-about")).toHaveText("Alles zum Entwurf");
  await expect(row.getByTestId("channel-row-members")).toHaveAttribute("data-count", "1");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(2);
  await expect(conversationLink(bensPage, name)).toHaveCount(0);

  // The search takes part of the name, ignoring case, and is kept in the URL.
  await bensPage.getByTestId("channel-search").fill(id.toUpperCase());
  await expectSearch(bensPage, id.toUpperCase());
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(1);
  await expect(row).toBeVisible();
  expect(new URL(bensPage.url()).searchParams.get("query")).toBe(id.toUpperCase());
  await bensPage.reload();
  await expect(bensPage.getByTestId("channel-search")).toHaveValue(id.toUpperCase());
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(1);
  await expect(row).toBeVisible();
  await bensPage.getByTestId("channel-search").fill("");
  await expectSearch(bensPage, "");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(2);
  expect(new URL(bensPage.url()).searchParams.has("query")).toBe(false);

  // "Join" opens the channel: Ben reads what is already there and writes too.
  await row.getByTestId("channel-join").click();
  await expectConversation(bensPage, name);
  await expect(conversationLink(bensPage, name)).toHaveAttribute("aria-current", "page");
  await expect(bodyAt(bensPage, 1)).toHaveText("Willkommen im neuen Channel");
  await sendMessage(bensPage, "Danke, bin dabei");
  await expect(bodyAt(page, 2)).toHaveText("Danke, bin dabei");
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Under "Browse channels" it now shows as joined and can be opened from there.
  await openView(bensPage, "channels");
  await expect(row).toHaveAttribute("data-joined", "true");
  await expect(row.getByTestId("channel-row-joined")).toBeVisible();
  await expect(row.getByTestId("channel-row-members")).toHaveAttribute("data-count", "2");
  await expect(row.getByTestId("channel-join")).toHaveCount(0);
  await row.getByTestId("channel-open").click();
  await expectConversation(bensPage, name);
});

test("the start of a channel names its creator only while the reader sees them as a member", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const name = `start-${unique()}`;
  const channel = await createChannel(bensPage, space, name);
  await postMessages(bensPage, channel, ["Hallo"]);
  await joinChannel(page, space, channel);
  await openConversation(page, name);
  const created = page.getByTestId("history-created");
  const byBen = new RegExp(`^#${name} wurde am \\d{1,2}\\. \\p{L}+ von ${ben.name} angelegt\\.$`, "u");
  const dayOnly = new RegExp(`^#${name} wurde am \\d{1,2}\\. \\p{L}+ angelegt\\.$`, "u");
  await expect(created).toHaveText(byBen);

  // Whom the reader does not see (a guest, specification 3.16), the line leaves unnamed.
  const creator = `/api/v1/spaces/${channel.spaceId}/members/${await ownMemberId(bensPage, space)}`;
  const isCreator = (url: URL) => url.pathname === creator;
  const failing = (status: number, code: string) => (route: Route) =>
    route.request().method() === "GET" ? route.fulfill(apiError(status, code)) : route.fallback();
  guard.allowStatus(404, creator);
  await page.route(isCreator, failing(404, "not_found"));
  await page.reload();
  await expect(created).toHaveText(dayOnly);
  await page.unroute(isCreator);

  // A lookup that fails otherwise does not pass for that: the line stays away.
  guard.allowStatus(403, creator);
  await page.route(isCreator, failing(403, "forbidden"));
  await page.reload();
  await expect(page.getByTestId("history-start")).toHaveAttribute("data-creator", "failed");
  await expect(created).toHaveCount(0);
  await page.unroute(isCreator);

  // Once Ben is removed from the Space, the open channel names only the day, without a reload.
  await page.reload();
  await expectConversation(page, name);
  await expect(created).toHaveText(byBen);
  await call(page, "DELETE", creator);
  await expect(created).toHaveText(dayOnly, SPREAD_TIMEOUT);
});

test("at 320 px, the start of a channel whose name has no break wraps instead of scrolling sideways", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  // As long as a name may be, without a hyphen to break at.
  const name = "w".repeat(80);
  const channel = await createChannel(page, space, name);
  await postMessages(page, channel, ["Hallo"]);
  await openConversation(page, name);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.getByTestId("history-created")).toHaveText(new RegExp(`^#${name} wurde am .+ angelegt\\.$`));
  const scroller = page.getByTestId("history-scroller");
  expect(await scroller.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test("a private channel stays hidden from outsiders and appears as soon as someone adds them", async ({
  page,
  newSession,
}) => {
  const { ben, bensPage } = await spaceWithTwo(page, newSession);
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");

  const name = `geheim-${unique()}`;
  const sent = page.waitForRequest((request) => request.method() === "POST");
  await createChannelInDialog(page, name, { private: true });
  expect((await sent).postDataJSON()).toEqual({ name, private: true });
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(conversationLink(page, name)).toHaveAttribute("data-kind", "private");
  await sendMessage(page, "Nur für uns");

  // For Ben it does not exist: neither in the sidebar nor when browsing, not even when searching for its name.
  await expect(conversationLink(bensPage, name)).toHaveCount(0);
  await bensPage.getByTestId("channel-search").fill(name);
  await expectSearch(bensPage, name);
  await expect(bensPage.getByTestId("channels-empty")).toContainText(name);
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(0);
  await expect(conversationLink(bensPage, name)).toHaveCount(0);

  // Anna adds him. The choice consists of the active members of the space who are not in the channel yet.
  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-row")).toHaveCount(1);
  await expect(page.getByTestId("channel-member-row")).toHaveAttribute("data-self", "true");
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await expect(page.getByTestId("add-channel-members-submit")).toBeDisabled();
  // The search runs on the server; whoever is selected stays at the top, even if the search does not find them.
  await page.getByTestId("member-search").fill("niemand, der so heißt");
  await expect(page.getByTestId("member-picker-empty")).toBeVisible();
  await page.getByTestId("member-search").fill(ben.name.toLowerCase());
  await memberOption(page, ben).click();
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  // Enter in the search field belongs to the search: members are only added with the button.
  let added = 0;
  const countAdded = (request: Request) => {
    if (request.method() === "PUT" && CHANNEL_MEMBER_PATH.test(new URL(request.url()).pathname)) {
      added += 1;
    }
  };
  page.on("request", countAdded);
  await page.getByTestId("member-search").press("Enter");
  // If Enter confirms a choice in an input method editor (IME), the field leaves the key alone; otherwise it keeps the
  // key from the form.
  const taken = (isComposing: boolean) =>
    page.getByTestId("member-search").evaluate((field, composing) => {
      const press = new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: composing,
        bubbles: true,
        cancelable: true,
      });
      field.dispatchEvent(press);
      return press.defaultPrevented;
    }, isComposing);
  expect(await taken(true)).toBe(false);
  expect(await taken(false)).toBe(true);
  await page.getByTestId("member-search").fill("niemand, der so heißt");
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("member-search").fill("");
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("add-channel-members-submit")).toBeEnabled();
  expect(added).toBe(0);
  page.off("request", countAdded);
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("toast-channel-members-added")).toBeVisible();
  await expect(channelMemberRow(page, ben)).toBeVisible();
  await expect(page.getByTestId("channel-member-row")).toHaveCount(2);
  // Now everyone belongs to it: nobody is left to choose.
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("add-channel-members-none")).toBeVisible();
  await page.getByTestId("add-channel-members-back").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // For Ben the channel appears in the sidebar without a reload; when browsing it stays hidden.
  await expect(conversationLink(bensPage, name)).toHaveAttribute("data-kind", "private");
  await expect(bensPage.getByTestId("channel-row")).toHaveCount(0);
  await openConversation(bensPage, name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Nur für uns");
  await sendMessage(bensPage, "Jetzt lese ich mit");
  await expect(bodyAt(page, 2)).toHaveText("Jetzt lese ich mit");
});

test('the name of a channel: typing aid, validation and "already taken" at the field', async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && CHANNEL_LIST_PATH.test(new URL(request.url()).pathname)) {
      requests.push(request.url());
    }
  });

  await page.getByTestId("create-channel").click();
  const dialog = page.getByTestId("create-channel-dialog");
  const input = page.getByTestId("channel-name-input");
  const error = page.getByTestId("channel-name-input-error");
  await expect(dialog).toBeVisible();

  // Without a name: the error appears at the field only after submitting, and nothing is sent.
  await expect(error).toHaveCount(0);
  await page.getByTestId("create-channel-submit").click();
  await expect(error).toHaveAttribute("data-code", "required");
  await expect(input).toHaveAttribute("aria-invalid", "true");

  // The typing aid lowercases and turns spaces into hyphens, when typing as well as when pasting.
  await input.fill("");
  await input.pressSequentially("Team Rot");
  await expect(input).toHaveValue("team-rot");
  // In the middle of the name the cursor stays where the typing happens.
  await input.evaluate((field: HTMLInputElement) => field.setSelectionRange(0, 0));
  await input.pressSequentially("Das ");
  await expect(input).toHaveValue("das-team-rot");
  await input.pressSequentially("X");
  await expect(input).toHaveValue("das-xteam-rot");
  await input.fill("  Größe  UND Maß ");
  await expect(input).toHaveValue("größe-und-maß-");
  await expect(error).toHaveCount(0);

  // What the typing aid does not fix, the validation reports: other characters, and hyphens only.
  for (const invalid of ["team_rot", "team.rot!", "---"]) {
    await input.fill(invalid);
    await page.getByTestId("create-channel-submit").click();
    await expect(error).toHaveAttribute("data-code", "invalid");
  }
  await input.fill("a".repeat(81));
  await page.getByTestId("create-channel-submit").click();
  await expect(error).toHaveAttribute("data-code", "too_long");
  await page.getByTestId("channel-topic-input").fill("t".repeat(251));
  await page.getByTestId("create-channel-submit").click();
  await expect(page.getByTestId("channel-topic-input-error")).toHaveAttribute("data-code", "too_long");
  await page.getByTestId("channel-topic-input").fill("");
  expect(requests).toHaveLength(0);

  // The name of the main channel is already taken: only the server knows that, and it shows at the field.
  guard.allowStatus(409, CHANNEL_LIST_PATH);
  await input.fill(main.name);
  await page.getByTestId("create-channel-submit").click();
  await expect(error).toHaveAttribute("data-code", "taken");
  await expect(page.getByTestId("create-channel-error")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(requests).toHaveLength(1);

  // Closing with unsaved input asks for confirmation.
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue(main.name);

  // With a free name the channel is created; letters of other scripts are allowed.
  const name = `größe-日本-${unique()}`;
  await input.fill(name);
  await expect(error).toHaveCount(0);
  await page.getByTestId("create-channel-submit").click();
  await expectConversation(page, name);
  await expect(dialog).toBeHidden();
  await expect(conversationLink(page, name)).toHaveAttribute("aria-current", "page");

  // An empty dialog closes with Escape without a confirmation prompt and returns the focus.
  await page.getByTestId("create-channel").click();
  await expect(dialog).toBeVisible();
  await expect(input).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("create-channel")).toBeFocused();
});

test("if the space already has as many channels as allowed, the dialog says so with the limit and stays open", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  // The server responds as if the space already had 1000 channels.
  guard.allowStatus(429, CHANNEL_LIST_PATH);
  await page.route(
    (url) => CHANNEL_LIST_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill(apiError(429, "limit_reached"));
        return;
      }
      await route.fallback();
    },
  );

  await page.getByTestId("create-channel").click();
  await page.getByTestId("channel-name-input").fill("einer-zu-viel");
  await page.getByTestId("create-channel-submit").click();
  const error = page.getByTestId("create-channel-error");
  await expect(error).toHaveAttribute("data-code", "limit_reached");
  await expect(error).toContainText("1.000 Channels");
  await expect(error).toContainText("archivierte mitgezählt");
  await expect(page.getByTestId("create-channel-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-name-input")).toHaveValue("einer-zu-viel");
});

test("a rename and a new topic show up immediately in the header and in the sidebar of the others", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `alt-${unique()}`, { topic: "Altes Thema" });
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);

  // The menu can be operated with the keyboard; whoever may change something finds "Settings" there.
  await page.getByTestId("conversation-menu").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("conversation-menu-content")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-details")).toHaveAttribute("data-editable", "true");
  await expect(page.getByTestId("conversation-menu-details")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("channel-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-settings-save")).toBeDisabled();
  await openChannelTab(page, "info");

  const renamed = `neu-${unique()}`;
  await page.getByTestId("channel-settings-name").fill(renamed.toUpperCase());
  await expect(page.getByTestId("channel-settings-name")).toHaveValue(renamed);
  await page.getByTestId("channel-settings-topic").fill("Neues Thema");
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  // Only what changed is sent, together with the version the input is based on.
  const request = await sent;
  expect(request.postDataJSON()).toEqual({ name: renamed, topic: "Neues Thema" });
  expect(request.headers()["if-match"]).toBe(channel.etag);
  // The focus is back on the button that opens the menu.
  await expect(page.getByTestId("conversation-menu")).toBeFocused();

  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("conversation-name")).toHaveText(renamed);
    await expect(view.getByTestId("conversation-topic")).toHaveText("Neues Thema");
    await expect(conversationLink(view, renamed)).toHaveAttribute("aria-current", "page");
    await expect(conversationLink(view, channel.name)).toHaveCount(0);
    await expect(view).toHaveTitle(`#${renamed} · ${space.name} · Nacho`);
  }

  // Ben belongs to the channel and may change the topic and description, but not the name or the properties.
  await openChannelSettings(bensPage);
  await expect(bensPage.getByTestId("channel-settings-form")).toHaveAttribute("data-editable", "true");
  await expect(bensPage.getByTestId("channel-settings-name")).not.toBeEditable();
  await expect(bensPage.getByTestId("channel-settings-topic")).toBeEditable();
  for (const key of ["private", "default", "main", "archived"]) {
    await expect(bensPage.getByTestId(`channel-setting-${key}`)).toBeDisabled();
    await expect(bensPage.getByTestId(`channel-setting-${key}-lock`)).toHaveAttribute("data-lock", "right");
  }
  await openChannelTab(bensPage, "info");
  await bensPage.getByTestId("channel-settings-topic").fill("Bens Thema");

  // While Ben is typing, Anna saves something else: his form says so and lets him choose.
  await openChannelInfo(page);
  await page.getByTestId("channel-settings-description").fill("Wozu das hier da ist");
  await saveChannelSettings(page);
  await expect(bensPage.getByTestId("conflict-notice")).toBeVisible();
  await expect(bensPage.getByTestId("channel-settings-save")).toBeDisabled();
  await bensPage.getByTestId("conflict-keep").click();
  await expect(bensPage.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(bensPage.getByTestId("channel-settings-description")).toHaveValue("Wozu das hier da ist");
  await expect(bensPage.getByTestId("channel-settings-topic")).toHaveValue("Bens Thema");
  const bensSave = bensPage.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(bensPage);
  expect((await bensSave).postDataJSON()).toEqual({ topic: "Bens Thema" });
  await expect(page.getByTestId("conversation-topic")).toHaveText("Bens Thema");
});

test("two tabs: whoever saves on an outdated version overwrites nothing and can choose", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const channel = await createChannel(page, space, `konflikt-${unique()}`);
  await openConversation(page, channel.name);
  // The second tab hears no events: its state stays old until it asks by itself.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expectConversation(secondTab, channel.name);

  await openChannelInfo(page);
  await page.getByTestId("channel-settings-topic").fill("aus Tab 1");
  await saveChannelSettings(page);
  await expect(page.getByTestId("conversation-topic")).toHaveText("aus Tab 1");

  guard.allowStatus(412, CONVERSATION_PATH);
  await openChannelInfo(secondTab);
  await expect(secondTab.getByTestId("channel-settings-topic")).toHaveValue("");
  await secondTab.getByTestId("channel-settings-description").fill("aus Tab 2");
  await secondTab.getByTestId("channel-settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("toast-channel-saved")).toHaveCount(0);
  await expect(secondTab.getByTestId("channel-settings-error")).toHaveCount(0);
  // While the conflict is open, saving is not possible; the input made in this tab is still there.
  await expect(secondTab.getByTestId("channel-settings-save")).toBeDisabled();
  await expect(secondTab.getByTestId("channel-settings-description")).toHaveValue("aus Tab 2");

  // "Apply my changes" puts them on top of the newer version: the topic from tab 1 stays.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("channel-settings-topic")).toHaveValue("aus Tab 1");
  await expect(secondTab.getByTestId("channel-settings-description")).toHaveValue("aus Tab 2");
  await saveChannelSettings(secondTab);

  await openChannelInfo(page);
  await expect(page.getByTestId("channel-settings-topic")).toHaveValue("aus Tab 1");
  await expect(page.getByTestId("channel-settings-description")).toHaveValue("aus Tab 2");
});

test("two tabs: after a conflict, the parts of the draft that still work on the newer version stay", async ({
  context,
  page,
  newSession,
  guard,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const everyone = await createChannel(page, space, `alle-${unique()}`);
  const closing = await createChannel(page, space, `zu-${unique()}`);
  // The second tab hears no events: its state stays old until it asks by itself.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await openConversation(secondTab, everyone.name);
  guard.allowStatus(412, CONVERSATION_PATH);

  // Tab 2 wants to make the channel a default channel and add everyone; meanwhile tab 1 makes it one without adding
  // anyone.
  await openChannelSettings(secondTab);
  await secondTab.getByTestId("channel-setting-default").click();
  await secondTab.getByTestId("channel-setting-addExistingMembers").click();
  await changeChannel(page, everyone, { default: true });
  await secondTab.getByTestId("channel-settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  // The wish is still there, although "default channel" is no longer a change of its own, and it goes to the server in
  // the form the server accepts.
  await expect(secondTab.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  await expect(secondTab.getByTestId("channel-setting-addExistingMembers")).toHaveAttribute("aria-checked", "true");
  const wished = secondTab.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(secondTab);
  expect((await wished).postDataJSON()).toEqual({ default: true, addExistingMembers: true });
  await expect(conversationLink(bensPage, everyone.name)).toBeVisible(SPREAD_TIMEOUT);

  // Tab 2 wants to make a channel private and give it a topic; meanwhile tab 1 makes it a default channel, and that
  // never becomes private.
  await openConversation(secondTab, closing.name);
  await openChannelSettings(secondTab);
  await secondTab.getByTestId("channel-setting-private").click();
  await openChannelTab(secondTab, "info");
  await secondTab.getByTestId("channel-settings-topic").fill("aus Tab 2");
  await changeChannel(page, closing, { default: true });
  await secondTab.getByTestId("channel-settings-save").click();
  await confirmAlert(secondTab);
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  // What is locked on the newer version drops out of the draft instead of locking the other switch as well; the rest
  // stays.
  await expect(secondTab.getByTestId("channel-setting-private")).toHaveAttribute("aria-checked", "false");
  await expect(secondTab.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(secondTab.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "default");
  await expect(secondTab.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  await expect(secondTab.getByTestId("channel-setting-default")).toBeEnabled();
  await expect(secondTab.getByTestId("channel-settings-topic")).toHaveValue("aus Tab 2");
  const kept = secondTab.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(secondTab);
  expect((await kept).postDataJSON()).toEqual({ topic: "aus Tab 2" });
  await expect(secondTab.getByTestId("conversation-header")).toHaveAttribute("data-kind", "public");
  await expect(secondTab.getByTestId("conversation-topic")).toHaveText("aus Tab 2");
});

test('the tab "Members" shows the roles from the list of the channel without loading the members of the space', async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // After a reload the page does not know the members of the space; the dialog still does not ask for them.
  await openConversation(page, main.name);
  await page.reload();
  await expectConversation(page, main.name);
  const asked: string[] = [];
  const noteAsked = (request: Request) => {
    const url = new URL(request.url());
    if (SPACE_MEMBERS_PATH.test(url.pathname)) {
      asked.push(url.search);
    }
  };
  page.on("request", noteAsked);

  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-row")).toHaveCount(1);
  await expect(page.getByTestId("channel-member-row").getByTestId("member-role")).toHaveAttribute("data-role", "owner");
  page.off("request", noteAsked);
  expect(asked).toEqual([]);
});

test("an archived channel shows everyone the notice instead of the composer until someone restores it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `ablage-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(page, "Von Anna");
  // Only once her message shows for Ben does his history know the position for his own.
  await expect(bodyAt(bensPage, 1)).toHaveText("Von Anna");
  await sendMessage(bensPage, "Von Ben");
  await expect(bodyAt(page, 2)).toHaveText("Von Ben");

  await openChannelSettings(page);
  await page.getByTestId("channel-setting-archived").click();
  const archiving = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await archiving).postDataJSON()).toEqual({ archived: true });

  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("archived-notice")).toBeVisible();
    await expect(view.getByTestId("composer")).toHaveCount(0);
    await expect(view.getByTestId("conversation-archived")).toBeVisible();
    await expect(conversationLink(view, channel.name)).toHaveAttribute("data-archived", "true");
  }
  // On his own message only what changes nothing remains.
  await openMessageMenu(bensPage, messageAt(bensPage, 2));
  await expect(bensPage.getByTestId("message-copy-link")).toBeVisible();
  await expect(bensPage.getByTestId("message-edit")).toHaveCount(0);
  await expect(bensPage.getByTestId("message-delete")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("message-menu-content")).toHaveCount(0);

  // Ben can no longer change anything: the menu shows "Details" and opens them, the dialog only has the current state.
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-details")).toHaveAttribute("data-editable", "false");
  await bensPage.getByTestId("conversation-menu-details").click();
  await expectChannelTab(bensPage, "info");
  await expect(bensPage.getByTestId("channel-settings-readonly")).toBeVisible();
  await expect(bensPage.getByTestId("channel-settings-topic")).not.toBeEditable();
  await expect(bensPage.getByTestId("channel-settings-save")).toHaveCount(0);
  await bensPage.getByTestId("channel-settings-close").click();
  await expect(bensPage.getByTestId("channel-dialog")).toBeHidden();
  // Nobody can be added any more.
  await openChannelMembers(bensPage);
  await expect(bensPage.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(bensPage.getByTestId("channel-members-add")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("channel-dialog")).toBeHidden();

  // Anna sees why nothing else can be changed, and restores the channel.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-settings-name")).not.toBeEditable();
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "archived");
  await expect(page.getByTestId("channel-setting-archived")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("channel-setting-archived").click();
  await expect(page.getByTestId("channel-settings-name")).toBeEditable();
  const restoring = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await restoring).postDataJSON()).toEqual({ archived: false });

  for (const view of [page, bensPage]) {
    await expect(view.getByTestId("composer-input")).toBeVisible();
    await expect(view.getByTestId("archived-notice")).toHaveCount(0);
    await expect(view.getByTestId("conversation-archived")).toHaveCount(0);
    await expect(conversationLink(view, channel.name)).toHaveAttribute("data-archived", "false");
  }
  await sendMessage(bensPage, "Es geht weiter");
  await expect(bodyAt(page, 3)).toHaveText("Es geht weiter");
});

test("whoever joins the space belongs to a default channel; it cannot be archived or deleted", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `fuer-alle-${unique()}`);
  await openConversation(page, channel.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);

  // When the channel becomes a default channel, the current members of the space can be added right away.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-addExistingMembers")).toHaveCount(0);
  await page.getByTestId("channel-setting-default").click();
  await page.getByTestId("channel-setting-addExistingMembers").click();
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await sent).postDataJSON()).toEqual({ default: true, addExistingMembers: true });
  // Ben is in without doing anything.
  await expect(conversationLink(bensPage, channel.name)).toHaveAttribute("data-kind", "public", SPREAD_TIMEOUT);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // What the server refuses for a default channel, the UI does not offer, and it says why.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  for (const key of ["private", "archived"]) {
    await expect(page.getByTestId(`channel-setting-${key}`)).toBeDisabled();
    await expect(page.getByTestId(`channel-setting-${key}-lock`)).toHaveAttribute("data-lock", "default");
  }
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-delete-note")).toHaveAttribute("data-reason", "default");
  await expect(page.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-leave")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("conversation-menu-content")).toHaveCount(0);

  // Whoever newly joins the space belongs to the main channel and to this one.
  const carlasPage = await newSession();
  await signUp(carlasPage, newPerson());
  await addMember(page, carlasPage, space);
  await expect(conversationLink(carlasPage, channel.name)).toBeVisible();
  await expect(carlasPage.getByTestId("channel-list").getByTestId("conversation-link")).toHaveCount(2);

  // Without the property the channel can be deleted again.
  await openConversation(page, channel.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "3", SPREAD_TIMEOUT);
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-default").click();
  await expect(page.getByTestId("channel-setting-archived")).toBeEnabled();
  const undone = page.waitForRequest((request) => request.method() === "PATCH");
  await saveChannelSettings(page);
  expect((await undone).postDataJSON()).toEqual({ default: false });
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-delete")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-delete-note")).toHaveCount(0);
});

test("a new main channel: everyone belongs to it, and nobody can leave it", async ({ page, newSession }) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `zentrale-${unique()}`);
  await openConversation(page, channel.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);

  await openChannelSettings(page);
  await page.getByTestId("channel-setting-main").click();
  // The main channel is automatically a default channel.
  await expect(page.getByTestId("channel-setting-default")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("channel-setting-default")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-default-lock")).toHaveAttribute("data-lock", "main");
  await expect(page.getByTestId("channel-setting-archived")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();

  // The step comes with a confirmation prompt; declining changes nothing.
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saves += 1;
    }
  });
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(channel.name);
  await cancelAlert(page);
  await expect(page.getByTestId("channel-dialog")).toBeVisible();
  expect(saves).toBe(0);
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("channel-settings-save").click();
  await confirmAlert(page);
  expect((await sent).postDataJSON()).toEqual({ main: true });
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  expect((await mainChannel(page, space)).id).toBe(channel.id);

  // Ben is in without doing anything and cannot leave: the menu says so instead of offering it.
  await expect(conversationLink(bensPage, channel.name)).toBeVisible(SPREAD_TIMEOUT);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await openConversation(bensPage, channel.name);
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-leave-note")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-menu-leave")).toHaveCount(0);
  await expect(bensPage.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("conversation-menu-content")).toHaveCount(0);

  // Neither can the owner; in the main channel no person can be removed. "Add" is there for bots, which belong only
  // where somebody adds them.
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-leave-note")).toBeVisible();
  await expect(page.getByTestId("conversation-menu-leave")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-delete-note")).toHaveAttribute("data-reason", "main");
  await expect(page.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await page.getByTestId("conversation-menu-members").click();
  await expect(page.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(page.getByTestId("channel-member-remove")).toHaveCount(0);
  await expect(page.getByTestId("channel-members-add")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  // It only hands its rank over to another channel; until then it stays public and not archived.
  await openChannelSettings(page);
  for (const key of ["main", "default", "private", "archived"]) {
    await expect(page.getByTestId(`channel-setting-${key}`)).toBeDisabled();
    await expect(page.getByTestId(`channel-setting-${key}-lock`)).toHaveAttribute("data-lock", "main");
  }
  await expect(page.getByTestId("channel-settings-name")).toBeEditable();
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();

  // The previous main channel has stayed a default channel and can now be left: afterwards the page goes to the new
  // one.
  await openConversation(bensPage, main.name);
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-channel-left")).toContainText(main.name);
  await expectConversation(bensPage, channel.name);
  await expect(conversationLink(bensPage, main.name)).toHaveCount(0);
});

test("leaving a channel; a private one disappears with its last member", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `offen-${unique()}`);
  await joinChannel(bensPage, space, open);
  await openConversation(page, open.name);
  await openConversation(bensPage, open.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Ben leaves the public channel: he is asked first, and afterwards he is in the main channel.
  await openChannelMenu(bensPage);
  await expect(bensPage.getByTestId("conversation-menu-delete")).toHaveCount(0);
  await bensPage.getByTestId("conversation-menu-leave").click();
  await cancelAlert(bensPage);
  await expectConversation(bensPage, open.name);
  await openChannelMenu(bensPage);
  await bensPage.getByTestId("conversation-menu-leave").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-channel-left")).toContainText(open.name);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, open.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
  // Anna sees without a reload that he is gone; for Ben the channel is available to join again.
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");
  await openView(bensPage, "channels");
  await expect(channelRow(bensPage, open.name)).toHaveAttribute("data-joined", "false");
  await expect(channelRow(bensPage, open.name).getByTestId("channel-join")).toBeVisible();

  // Anna is the only member of a private channel: the confirmation prompt says that it disappears with her.
  const closed = await createChannel(page, space, `allein-${unique()}`, { private: true });
  await openConversation(page, closed.name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-leave").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("letzte Mitglied");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-left")).toContainText(closed.name);
  await expectConversation(page, main.name);
  await expect(conversationLink(page, closed.name)).toHaveCount(0);
  await expect(page.getByTestId("toast-conversation-gone")).toHaveCount(0);
  expect(await conversationExists(page, closed)).toBe(false);
});

test("whoever is removed from the last opened channel while the page shows another space lands in the main channel when switching back", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  await addToChannel(page, closed, bensId);
  // Ben has a second space. He opens the channel in the first one and then switches over without a reload: the page
  // still knows the list of the first space with the channel.
  const elsewhere = await createSpace(bensPage);
  await expectInSpace(bensPage, elsewhere);
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await openConversation(bensPage, closed.name);
  await railItem(bensPage, elsewhere.slug).click();
  await expectInSpace(bensPage, elsewhere);

  // Anna removes him. His page hears about it and first asks for the counters; nothing else gives a reason for that
  // right now.
  const heard = bensPage.waitForRequest((request) => new URL(request.url()).pathname === UNREAD_PATH);
  await removeFromChannel(page, closed, bensId);
  await heard;

  // Back in the space, the page does not choose from the earlier list: the channel no longer exists for him.
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
});

test('"Browse channels" also offers leaving; while a join is in progress, "Open" leads nowhere', async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const open = await createChannel(page, space, `raus-${unique()}`);
  await joinChannel(bensPage, space, open);
  await openConversation(page, open.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
  await openView(bensPage, "channels");
  const row = channelRow(bensPage, open.name);
  const mainRow = channelRow(bensPage, main.name);
  await expect(row).toHaveAttribute("data-joined", "true");
  // Nobody leaves the main channel.
  await expect(mainRow.getByTestId("channel-open")).toHaveAttribute("href", /.+/);
  await expect(mainRow.getByTestId("channel-leave")).toHaveCount(0);

  // "Leave" asks first; whoever cancels stays.
  await row.getByTestId("channel-leave").click();
  await expect(bensPage.getByTestId("alert-dialog")).toContainText(open.name);
  await cancelAlert(bensPage);
  await expect(row).toHaveAttribute("data-joined", "true");
  await row.getByTestId("channel-leave").click();
  // The server has already delivered the new overview, but the page does not have it yet: until then the row stays
  // locked instead of offering to leave the channel a second time.
  const lists = await holdResponses(bensPage, CHANNEL_LIST_PATH);
  await confirmAlert(bensPage);
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  await expect(row.getByTestId("channel-leave")).toHaveAttribute("aria-busy", "true");
  await expect(row.getByTestId("channel-leave")).toBeDisabled();
  await expect(mainRow.getByTestId("channel-open")).toHaveAttribute("aria-disabled", "true");
  await lists.release();
  await expect(bensPage.getByTestId("toast-channel-left")).toContainText(open.name);
  // The overview stays and offers the channel for joining again; for Anna, Ben is gone without a reload.
  await expect(row).toHaveAttribute("data-joined", "false");
  await expect(row.getByTestId("channel-row-members")).toHaveAttribute("data-count", "1");
  await expect(row.getByTestId("channel-join")).toBeVisible();
  await expect(row.getByTestId("channel-leave")).toHaveCount(0);
  await expect(conversationLink(bensPage, open.name)).toHaveCount(0);
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");

  // The join hangs: until it is through, "Open" in the other rows has no target, neither for the mouse nor for the
  // keyboard.
  let letThrough = () => {};
  const held = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  await bensPage.route(
    (url) => CHANNEL_MEMBER_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() === "PUT") {
        await held;
      }
      await route.fallback();
    },
  );
  await row.getByTestId("channel-join").click();
  await expect(row.getByTestId("channel-join")).toHaveAttribute("aria-busy", "true");
  await expect(mainRow.getByTestId("channel-open")).toHaveAttribute("aria-disabled", "true");
  await expect(mainRow.getByTestId("channel-open")).not.toHaveAttribute("href");
  letThrough();
  await expectConversation(bensPage, open.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
});

test("whoever is removed from a channel loses it immediately; the open view leads back", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const closed = await createChannel(page, space, `intern-${unique()}`, { private: true });
  await addToChannel(page, closed, bensId);
  await openConversation(page, closed.name);
  await openConversation(bensPage, closed.name);
  await sendMessage(bensPage, "Noch bin ich da");
  await expect(bodyAt(page, 1)).toHaveText("Noch bin ich da");

  // Ben cannot remove anyone; Anna as owner can, after a confirmation prompt.
  await openChannelMembers(bensPage);
  await expect(bensPage.getByTestId("channel-member-row")).toHaveCount(2);
  await expect(bensPage.getByTestId("channel-member-remove")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect(bensPage.getByTestId("channel-dialog")).toBeHidden();

  await openChannelMembers(page);
  await expect(page.getByTestId("channel-member-remove")).toHaveCount(1);
  await channelMemberRow(page, ben).getByTestId("channel-member-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(ben.name);
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-member-removed")).toContainText(ben.name);
  await expect(channelMemberRow(page, ben)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "1");

  // The private channel no longer exists for Ben: the view says so and leads to the main channel.
  await expect(bensPage.getByTestId("toast-conversation-gone")).toBeVisible();
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, closed.name)).toHaveCount(0);

  // Removed from a public channel, Ben still sees it: the page offers him to join.
  const open = await createChannel(page, space, `offen-${unique()}`);
  await addToChannel(page, open, bensId);
  await openConversation(bensPage, open.name);
  await openConversation(page, open.name);
  await openChannelMembers(page);
  await channelMemberRow(page, ben).getByTestId("channel-member-remove").click();
  await confirmAlert(page);
  await expect(channelMemberRow(page, ben)).toHaveCount(0);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(open.name);
  await expect(bensPage.getByTestId("composer")).toHaveCount(0);
  await expect(conversationLink(bensPage, open.name)).toHaveCount(0);
});

test("an earlier response does not bring back what has gone in the meantime, and does not report as gone what has come in the meantime", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const channel = await createChannel(page, space, `kurz-${unique()}`, { private: true });
  await addToChannel(page, channel, bensId);
  await expect(conversationLink(bensPage, channel.name)).toBeVisible();

  // The channel changes; Ben's page asks for it, and the response gets stuck on the way.
  const details = await holdResponses(bensPage, CONVERSATION_PATH);
  await changeChannel(page, channel, { topic: "vorher" });
  await expect.poll(() => details.waiting()).toBeGreaterThan(0);
  // Meanwhile Anna removes him: the channel no longer exists for Ben.
  await removeFromChannel(page, channel, bensId);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);
  // The earlier response still lists him as a member. It does not add the channel back.
  await details.release();
  await sendMessage(page, "Marke");
  await expect(bodyAt(bensPage, 1)).toHaveText("Marke");
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);

  // The other way round: Ben's list is reloading when he creates a private channel himself. The earlier response does
  // not know that channel.
  const lists = await holdResponses(bensPage, CONVERSATION_LIST_PATH);
  const other = await createChannel(page, space, `dazu-${unique()}`, { private: true });
  await addToChannel(page, other, bensId);
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  const own = `eigener-${unique()}`;
  await createChannelInDialog(bensPage, own, { private: true });
  await lists.release();
  // The newer list is shown, and his own channel is not "gone".
  await expect(conversationLink(bensPage, other.name)).toBeVisible();
  await expectConversation(bensPage, own);
  await expect(conversationLink(bensPage, own)).toHaveAttribute("aria-current", "page");
  await expect(bensPage.getByTestId("toast-conversation-gone")).toHaveCount(0);
});

test("a new channel shows everyone who joined, also while the list was still loading", async ({ page, newSession }) => {
  const events: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => events.push(payload.toString()));
  });
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  // Ben's joining the Space reloads Anna's list after a delay: that is over.
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");

  // Anna's list loads the new channel, and the response gets stuck on the way.
  const lists = await holdResponses(page, CONVERSATION_LIST_PATH);
  const channel = await createChannel(page, space, `frisch-${unique()}`);
  const told = () =>
    events.filter((event) => event.includes('"conversation.changed"') && event.includes(channel.id)).length;
  await expect.poll(() => lists.waiting()).toBeGreaterThan(0);
  await expect.poll(told).toBe(1);
  // Meanwhile Ben joins: the response does not know that, and the channel is not in the list yet.
  await joinChannel(bensPage, space, channel);
  await expect.poll(told).toBe(2);
  await lists.release();
  await openConversation(page, channel.name);
  await expect(page.getByTestId("conversation-members")).toHaveAttribute("data-count", "2");
});

test("a deleted channel disappears for everyone immediately; the open view leads back", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `weg-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await openConversation(bensPage, channel.name);
  await sendMessage(bensPage, "Gleich ist alles weg");
  await expect(bodyAt(page, 1)).toHaveText("Gleich ist alles weg");

  // Whoever still has the channel open asks for it and so learns that it no longer exists. A read state report that
  // became due shortly before the deletion arrives only afterwards and does not find it either.
  guard.allowStatus(404, CONVERSATION_PATH);
  guard.allowStatus(404, READ_STATE_PATH);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-delete").click();
  // The confirmation prompt names the channel and says that this is permanent.
  await expect(page.getByTestId("alert-dialog")).toContainText(channel.name);
  await expect(page.getByTestId("alert-dialog")).toContainText("endgültig");
  await cancelAlert(page);
  await expectConversation(page, channel.name);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-delete").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-deleted")).toContainText(channel.name);
  await expectConversation(page, main.name);
  await expect(conversationLink(page, channel.name)).toHaveCount(0);
  await expect(page.getByTestId("toast-conversation-gone")).toHaveCount(0);

  // Ben had it open: the view says that it no longer exists and leads to the main channel.
  await expect(bensPage.getByTestId("toast-conversation-gone")).toBeVisible();
  await expectConversation(bensPage, main.name);
  await expect(conversationLink(bensPage, channel.name)).toHaveCount(0);
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(channelRow(bensPage, channel.name)).toHaveCount(0);
  expect(await conversationExists(page, channel)).toBe(false);
});

test("whoever deletes a channel arrives in the main channel even if the browser is late with the step back", async ({
  page,
  guard,
}) => {
  guard.allowLosingAccess();
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const channel = await createChannel(page, space, `weg-${unique()}`);
  await openConversation(page, channel.name);
  // The view still has the channel open when it hears of its end, and asks for it.
  guard.allowStatus(404, CONVERSATION_PATH);
  await openChannelMenu(page);
  await page.getByTestId("conversation-menu-delete").click();
  await confirmBeforeStepBack(page);
  await expect(page).toHaveURL(conversationUrl(space.slug, main.id));
  await expect(page.getByTestId("toast-channel-deleted")).toContainText(channel.name);
  await expectConversation(page, main.name);
  await expect(page.getByTestId("toast-conversation-gone")).toHaveCount(0);
});

test("when a channel becomes private, everyone who does not belong to it loses it", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `bald-privat-${unique()}`);
  await openConversation(page, channel.name);
  const path = new URL(page.url()).pathname;

  // Ben sees the public channel without belonging to it; he has no menu there.
  await bensPage.goto(path);
  await expect(bensPage.getByTestId("join-channel")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-name")).toHaveText(channel.name);
  await expect(bensPage.getByTestId("conversation-menu")).toHaveCount(0);
  await expect(bensPage.getByTestId("connection-status")).toHaveAttribute("data-status", "open");

  // Whoever has it open asks for it after the change and so learns that it no longer exists for them.
  guard.allowStatus(404, CONVERSATION_PATH);
  await openChannelSettings(page);
  await page.getByTestId("channel-setting-private").click();
  await page.getByTestId("channel-settings-save").click();
  await expect(page.getByTestId("alert-dialog")).toContainText(channel.name);
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-saved")).toBeVisible();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(conversationLink(page, channel.name)).toHaveAttribute("data-kind", "private");

  await expect(bensPage.getByTestId("toast-conversation-gone")).toBeVisible();
  await expectConversation(bensPage, main.name);
  await openView(bensPage, "channels");
  await expect(bensPage.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(channelRow(bensPage, channel.name)).toHaveCount(0);

  // A private channel never becomes public again: the switch is locked and says why.
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-private")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "private");
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();

  // An owner also manages a channel she does not belong to. But only a member can make it private: otherwise it would
  // be gone for her as well, and nobody would see a channel without members any more.
  await openConversation(bensPage, main.name);
  const bens = `bens-${unique()}`;
  await createChannelInDialog(bensPage, bens);
  await page.goto(new URL(bensPage.url()).pathname);
  await expect(page.getByTestId("join-channel")).toBeVisible();
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
  await openChannelMenu(page);
  await expect(page.getByTestId("conversation-menu-leave")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-leave-note")).toHaveCount(0);
  await expect(page.getByTestId("conversation-menu-delete")).toBeVisible();
  await page.getByTestId("conversation-menu-details").click();
  await expect(page.getByTestId("channel-dialog")).toBeVisible();
  await expect(page.getByTestId("channel-settings-name")).toBeEnabled();
  await expect(page.getByTestId("channel-setting-private")).toBeDisabled();
  await expect(page.getByTestId("channel-setting-private-lock")).toHaveAttribute("data-lock", "member");
  await page.getByTestId("channel-settings-close").click();
  await expect(page.getByTestId("channel-dialog")).toBeHidden();

  // After joining it works, and the channel stays there for both.
  await page.getByTestId("join-channel-submit").click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await openChannelSettings(page);
  await expect(page.getByTestId("channel-setting-private")).toBeEnabled();
  await page.getByTestId("channel-setting-private").click();
  await page.getByTestId("channel-settings-save").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-saved").last()).toBeVisible();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(bensPage.getByTestId("conversation-header")).toHaveAttribute("data-kind", "private");
  await expect(conversationLink(bensPage, bens)).toHaveAttribute("data-kind", "private");
});

test("starting a direct message: with two and with three people, and whoever starts it again lands in the same one", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const dialog = page.getByTestId("new-direct-dialog");
  const directs = page.getByTestId("direct-list").getByTestId("conversation-link");

  // The choice consists of the other active members of the space; without a selection nothing can be opened. The picker
  // asks the server for one page of active members, never for the whole list.
  const asked: URLSearchParams[] = [];
  const noteAsked = (request: Request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && SPACE_MEMBERS_PATH.test(url.pathname)) {
      asked.push(url.searchParams);
    }
  };
  page.on("request", noteAsked);
  await page.getByTestId("new-direct").click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  page.off("request", noteAsked);
  expect(asked.length).toBeGreaterThan(0);
  for (const params of asked) {
    expect(params.get("status")).toBe("active");
    expect(params.get("cursor")).toBeNull();
  }
  await expect(page.getByTestId("member-option")).toHaveCount(2);
  await expect(memberOption(page, anna)).toHaveCount(0);
  await expect(page.getByTestId("new-direct-submit")).toBeDisabled();
  await page.getByTestId("member-search").fill(ben.name);
  await expect(page.getByTestId("member-option")).toHaveCount(1);
  await memberOption(page, ben).click();
  await expect(page.getByTestId("new-direct-count")).toHaveAttribute("data-count", "1");
  await page.getByTestId("new-direct-submit").click();

  // The conversation opens and is named after the other person; its menu manages nothing, unlike a channel's.
  await expectConversation(page, ben.name);
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "dm");
  await expectDirectMenu(page);
  await expect(conversationLink(page, ben.name)).toHaveAttribute("aria-current", "page");
  const first = page.url();
  // For Ben it appears under Anna's name without a reload.
  await expect(conversationLink(bensPage, anna.name)).toHaveAttribute("data-kind", "dm");
  await sendMessage(page, "Hallo Ben");
  await expect(conversationLink(bensPage, anna.name)).toHaveAttribute("data-unread", "1");
  // Its start says nothing about who opened it.
  await expect(page.getByTestId("history-start")).toHaveAttribute("data-creator", "known");
  await expect(page.getByTestId("history-created")).toHaveCount(0);

  // Choosing the same person again lands in the same conversation; no second one is created.
  await openView(page, "members");
  await page.getByTestId("new-direct").click();
  await expect(dialog).toBeVisible();
  await memberOption(page, ben).click();
  await page.getByTestId("new-direct-submit").click();
  await expectConversation(page, ben.name);
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(first);
  await expect(bodyAt(page, 1)).toHaveText("Hallo Ben");
  // Next to it stands only the chat with oneself.
  await expect(directs).toHaveCount(2);

  // With three people it is a separate conversation, named after the two others.
  await page.getByTestId("new-direct").click();
  await expect(dialog).toBeVisible();
  await memberOption(page, ben).click();
  await memberOption(page, carla).click();
  await expect(page.getByTestId("new-direct-count")).toHaveAttribute("data-count", "2");
  // Closing with a selection asks for confirmation.
  await page.keyboard.press("Escape");
  await cancelAlert(page);
  await page.getByTestId("new-direct-submit").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "group_dm");
  await expect(page.getByTestId("conversation-name")).toContainText(ben.name);
  await expect(page.getByTestId("conversation-name")).toContainText(carla.name);
  await expectDirectMenu(page);
  expect(page.url()).not.toBe(first);
  await expect(directs).toHaveCount(3);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await sendMessage(page, "Hallo ihr beiden");

  // For both it appears in the sidebar without a reload, with the unread count.
  for (const view of [bensPage, carlasPage]) {
    const group = view.locator('[data-testid="conversation-link"][data-kind="group_dm"]');
    await expect(group).toHaveAttribute("data-unread", "1");
    await expect(group).toContainText(anna.name);
  }
  await carlasPage.locator('[data-testid="conversation-link"][data-kind="group_dm"]').click();
  await expect(carlasPage.getByTestId("conversation-header")).toHaveAttribute("data-kind", "group_dm");
  await expect(bodyAt(carlasPage, 1)).toHaveText("Hallo ihr beiden");
  await sendMessage(carlasPage, "Hallo zurück");
  await expect(bodyAt(page, 2)).toHaveText("Hallo zurück");
});

test("everybody has a chat with themselves from the start, for notes, and cannot remove it", async ({ page }) => {
  const anna = newPerson();
  await signUp(page, anna);
  await createSpace(page);
  const name = `${anna.name} (du)`;

  // It is there without anybody opening it, and says what it is for instead of asking for a first message.
  await expect(page.getByTestId("direct-list").getByTestId("conversation-link")).toHaveCount(1);
  await openConversation(page, name);
  await expect(page.getByTestId("conversation-header")).toHaveAttribute("data-kind", "dm");
  await expect(page.getByTestId("history-empty")).toContainText("Dieser Chat gehört nur dir");
  await expect(page.getByTestId("composer-input")).toHaveAccessibleName("Etwas notieren");
  // Neither a way to leave or delete it nor a call with oneself.
  await expectDirectMenu(page);
  await expect(page.getByTestId("call-start")).toHaveCount(0);

  await sendMessage(page, "Käse kaufen");
  await expect(page.getByTestId("history-own")).toBeVisible();
  await expect(conversationLink(page, name)).toHaveAttribute("data-unread", "0");
  await page.reload();
  await expectConversation(page, name);
  await expect(bodyAt(page, 1)).toHaveText("Käse kaufen");
});

test("whoever is no longer active in the meantime drops out of the selection; the others stay selected", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const { ben, space } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const carlasId = await ownMemberId(carlasPage, space);
  // The server refuses anyone it no longer knows as an active member: the direct message at the field, adding with
  // not_found.
  guard.allowStatus(400, /^\/api\/v1\/spaces\/[^/]+\/direct-conversations$/);
  guard.allowStatus(404, CHANNEL_MEMBER_PATH);

  // Anna selects Ben and Carla for a direct message; before she opens it, someone deactivates Carla.
  await page.getByTestId("new-direct").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await memberOption(page, carla).click();
  await memberOption(page, ben).click();
  await setMemberStatus(page, space, carlasId, "deactivated");
  await page.getByTestId("new-direct-submit").click();
  await expect(page.getByTestId("new-direct-error")).toBeVisible();
  await expect(memberOption(page, carla)).toHaveCount(0);
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("new-direct-count")).toHaveAttribute("data-count", "1");
  await page.getByTestId("new-direct-submit").click();
  await expectConversation(page, ben.name);

  // The same when adding to a channel: whoever the server no longer knows drops out; whoever is left is added with the
  // next attempt.
  await setMemberStatus(page, space, carlasId, "active");
  const channel = await createChannel(page, space, `auswahl-${unique()}`, { private: true });
  await openConversation(page, channel.name);
  await openChannelMembers(page);
  await page.getByTestId("channel-members-add").click();
  await expect(page.getByTestId("member-picker")).toHaveAttribute("data-settled", "true");
  await memberOption(page, carla).click();
  await memberOption(page, ben).click();
  await setMemberStatus(page, space, carlasId, "deactivated");
  await page.getByTestId("add-channel-members-submit").click();
  await expect(errorToast(page, "not_found")).toBeVisible();
  await expect(memberOption(page, carla)).toHaveCount(0);
  await expect(memberOption(page, ben)).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("add-channel-members-submit").click();
  await expect(page.getByTestId("toast-channel-members-added")).toBeVisible();
  await expect(channelMemberRow(page, ben)).toBeVisible();
  await expect(channelMemberRow(page, carla)).toHaveCount(0);
});

test("the picker for adding pages on with the same filters and shows an error in place", async ({
  page,
  newSession,
  guard,
}) => {
  const { ben, space } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const channel = await createChannel(page, space, `blaettern-${unique()}`, { private: true });
  await openConversation(page, channel.name);
  await openChannelMembers(page);

  // The server returns the choice in pages of 50; the test makes it respond in pages of 1 and records what was asked
  // for.
  let failing = false;
  const asked: URLSearchParams[] = [];
  await page.route(
    (url) => SPACE_MEMBERS_PATH.test(url.pathname) && url.searchParams.has("outside"),
    async (route) => {
      const url = new URL(route.request().url());
      asked.push(new URLSearchParams(url.searchParams));
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      url.searchParams.set("limit", "1");
      await route.continue({ url: url.toString() });
    },
  );
  guard.allowStatus(500, SPACE_MEMBERS_PATH);

  await page.getByTestId("channel-members-add").click();
  const picker = page.getByTestId("member-picker");
  const options = page.getByTestId("member-option");
  await expect(picker).toHaveAttribute("data-settled", "true");
  await expect(options).toHaveCount(1);

  // If the next page fails, the error appears below the list, and the first page stays.
  failing = true;
  await page.getByTestId("member-picker-more").click();
  const failure = picker.getByTestId("error-panel");
  await expect(failure).toHaveAttribute("data-code", "internal", { timeout: 20_000 });
  await expect(failure).toContainText("e2e-internal");
  await expect(options).toHaveCount(1);
  await expect(page.getByTestId("member-picker-more")).toHaveCount(0);
  failing = false;
  await failure.getByRole("button").click();
  await expect(options).toHaveCount(2);
  await expect(failure).toHaveCount(0);
  await expect(memberOption(page, ben)).toBeVisible();
  await expect(memberOption(page, carla)).toBeVisible();

  // Every further page asks with the cursor of the previous one and the same filters as the first.
  const later = asked.filter((params) => params.has("cursor"));
  expect(later.length).toBeGreaterThan(0);
  for (const params of later) {
    expect(params.get("outside")).toBe(channel.id);
    expect(params.get("status")).toBe("active");
    expect(params.get("query")).toBeNull();
  }
});

test('"Browse channels" pages, says when nothing matches, and shows an error in place', async ({ page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const id = unique();
  // The names start so that they stand next to each other when sorted by name.
  const names = [`zz-${id}-a`, `zz-${id}-b`, `zz-${id}-c`];
  for (const name of names) {
    await createChannel(page, space, name, { description: `Beschreibung von ${name}` });
  }

  // The server returns pages of 50; the test makes it respond in pages of 2 and counts the requests.
  let failing = false;
  const asked: (string | null)[] = [];
  await page.route(
    (url) => CHANNEL_LIST_PATH.test(url.pathname),
    async (route) => {
      const url = new URL(route.request().url());
      asked.push(url.searchParams.get("query"));
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      url.searchParams.set("limit", "2");
      await route.continue({ url: url.toString() });
    },
  );

  await openView(page, "channels");
  await expect(page.getByTestId("channel-rows")).toHaveAttribute("data-complete", "false");
  await expect(page.getByTestId("channel-row")).toHaveCount(2);
  await page.getByTestId("channels-more").click();
  await expect(page.getByTestId("channel-row")).toHaveCount(4);
  await expect(page.getByTestId("channel-rows")).toHaveAttribute("data-complete", "true");
  await expect(page.getByTestId("channels-more")).toHaveCount(0);
  // Sorted by name; without a topic the row shows the description.
  expect(await shownChannels(page)).toEqual([main.name, ...names].sort());
  await expect(channelRow(page, names[0] ?? "").getByTestId("channel-row-about")).toHaveText(
    `Beschreibung von ${names[0]}`,
  );

  // The search does not ask on every keystroke: one request goes out for the whole word.
  asked.length = 0;
  await page.getByTestId("channel-search").pressSequentially(`${id}-b`);
  await expectSearch(page, `${id}-b`);
  await expect(page.getByTestId("channel-row")).toHaveCount(1);
  await expect(channelRow(page, names[1] ?? "")).toBeVisible();
  expect(asked).toEqual([`${id}-b`]);

  // If nothing matches, the list says so and names the search term.
  await page.getByTestId("channel-search").fill("gibt-es-nicht");
  await expectSearch(page, "gibt-es-nicht");
  await expect(page.getByTestId("channels-empty")).toContainText("gibt-es-nicht");
  await expect(page.getByTestId("channel-row")).toHaveCount(0);
  // While the next search is pending, the list does not claim that there is nothing: nobody knows that yet.
  const held = await holdResponses(page, CHANNEL_LIST_PATH);
  await page.getByTestId("channel-search").fill(`${id}-c`);
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-query", `${id}-c`);
  await expect.poll(held.waiting).toBe(1);
  await expect(page.getByTestId("channels-pending")).toBeVisible();
  await expect(page.getByTestId("channels-empty")).toHaveCount(0);
  await held.release();
  await expectSearch(page, `${id}-c`);
  await expect(channelRow(page, names[2] ?? "")).toBeVisible();
  // Anything longer than any name cannot match: the page does not ask the server for it at all.
  asked.length = 0;
  const endless = "x".repeat(81);
  await page.getByTestId("channel-search").fill(endless);
  await expect(page.getByTestId("channel-browser")).toHaveAttribute("data-query", endless);
  await expect(page.getByTestId("channels-empty")).toBeVisible();
  expect(asked).toEqual([]);
  // Back at the list without a search, all pages that were already loaded are shown again.
  await page.getByTestId("channel-search").fill("");
  await expectSearch(page, "");
  await expect(page.getByTestId("channel-row")).toHaveCount(4);

  // If loading fails, the error appears where the list would be, with a retry.
  guard.allowStatus(500, CHANNEL_LIST_PATH);
  failing = true;
  await page.reload();
  await expect(page.getByTestId("channels").getByTestId("error-panel")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("channel-search")).toBeVisible();
  failing = false;
  await page.getByTestId("channels").getByTestId("error-panel").getByRole("button").click();
  await expect(page.getByTestId("channel-row")).toHaveCount(2);
});

test("a channel and a direct message are semibold exactly while they report something unread", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  const channel = conversationLink(bensPage, main.name);
  const dm = conversationLink(bensPage, anna.name);

  // Ben looks elsewhere. What he has read is in normal weight, like the rest of the sidebar.
  await openView(bensPage, "members");
  await expect(channel).toHaveAttribute("data-unread", "0");
  await expect(conversationName(bensPage, main.name)).toHaveCSS("font-weight", "400");
  for (const entry of ["nav-channels", "nav-threads", "nav-drafts", "nav-search", "switcher-open"]) {
    await expect(bensPage.getByTestId(entry)).toHaveCSS("font-weight", "400");
  }

  // Anna writes in both: both names turn semibold, next to their counter.
  await postMessages(page, main, ["Im Kanal"]);
  await postMessages(page, direct, ["Unter vier Augen"]);
  for (const link of [channel, dm]) {
    await expect(link).toHaveAttribute("data-unread", "1");
    await expect(link.getByTestId("unread-count")).toHaveText("1");
    await expect(link.getByTestId("conversation-link-name")).toHaveCSS("font-weight", "600");
  }

  // Read, each is in normal weight again; the other stays semibold until it is read too.
  await openConversation(bensPage, main.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Im Kanal");
  await expect(channel).toHaveAttribute("data-unread", "0");
  await expect(conversationName(bensPage, main.name)).toHaveCSS("font-weight", "400");
  await expect(conversationName(bensPage, anna.name)).toHaveCSS("font-weight", "600");
  await openConversation(bensPage, anna.name);
  await expect(bodyAt(bensPage, 1)).toHaveText("Unter vier Augen");
  await expect(dm).toHaveAttribute("data-unread", "0");
  await expect(conversationName(bensPage, anna.name)).toHaveCSS("font-weight", "400");

  // "Mark as unread" makes the name semibold again.
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(dm).toHaveAttribute("data-unread", "1");
  await expect(conversationName(bensPage, anna.name)).toHaveCSS("font-weight", "600");
});
