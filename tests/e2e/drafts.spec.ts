import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import {
  cancelAlert,
  confirmAlert,
  confirmBeforeStepBack,
  createSpace,
  expectInSpace,
  expectLayersClosed,
  expectShell,
  newSpace,
  railItem,
  type SpaceSeed,
  signOut,
  signUp,
} from "./support/app.ts";
import {
  archiveChannel,
  bodyAt,
  type Conversation,
  changeChannel,
  conversationLink,
  createChannel,
  expectConversation,
  joinChannel,
  mainChannel,
  openConversation,
  ownMemberId,
  sendMessage,
  spaceWithTwo,
} from "./support/chat.ts";
import { expectField } from "./support/composer.ts";
import { attach, pending, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, mainInput, openThread, suggestion, thread, threadInput } from "./support/interaction.ts";
import { newPerson, type Person, signIn } from "./support/sign-in.ts";
import { unique } from "./support/unique.ts";

// A draft goes to the server two seconds after the last key, and from there to the other devices.
const ARRIVAL_TIMEOUT_MS = 10_000;
const DRAFT_PATH = /\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/draft(?:\?|$)/;

/** Signs the person in on another device; afterwards it shows the conversation. */
async function otherDevice(
  newSession: () => Promise<Page>,
  person: Person,
  space: SpaceSeed,
  conversation: Conversation,
): Promise<Page> {
  const device = await newSession();
  await device.goto("/sign-in");
  await signIn(device, person);
  await expectShell(device, person);
  await device.goto(`/s/${space.slug}/c/${conversation.id}`);
  await expectConversation(device, conversation.name);
  return device;
}

/** Writes on at the end of what the field holds. */
async function writeOn(input: Locator, text: string): Promise<void> {
  await input.click();
  // On a Mac, the End key does not move the caret in a text field, and it would stay where the click put it.
  await input.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
  await input.pressSequentially(text);
}

/** The mark of a waiting draft at a conversation in the sidebar. */
function pencil(page: Page, name: string): Locator {
  return conversationLink(page, name).getByTestId("conversation-link-draft");
}

/** The drafts the sidebar counts: those whose composer is not open. */
async function expectWaiting(page: Page, count: number): Promise<void> {
  await expect(page.getByTestId("nav-drafts")).toHaveAttribute("data-drafts", String(count), {
    timeout: ARRIVAL_TIMEOUT_MS,
  });
}

/** Opens the overview through the sidebar. */
async function openDrafts(page: Page): Promise<void> {
  await page.getByTestId("nav-drafts").click();
  await expect(page.getByTestId("drafts")).toBeVisible();
  await expect(page.getByTestId("tab-drafts")).toHaveAttribute("data-state", "active");
}

/** The draft of a conversation in the overview, or the one of a thread in it. */
function draftRow(page: Page, conversation: Conversation, inThread = false): Locator {
  const row = page.locator(`[data-testid="draft-row"][data-conversation-id="${conversation.id}"]`);
  return inThread
    ? row.and(page.locator("[data-thread-root-id]"))
    : row.and(page.locator(":not([data-thread-root-id])"));
}

test("a text begun on one device is finished on the other, with its mentions, and nobody else sees it", async ({
  page,
  newSession,
}) => {
  const { anna, ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  const other = await createChannel(page, space, `daneben-${unique()}`);
  const phone = await otherDevice(newSession, anna, space, other);

  const input = mainInput(page);
  await input.click();
  await input.pressSequentially(`Hallo @${ben.name.slice(0, 8)}`);
  await suggestion(page, `member:${bensId}`).click();
  await input.pressSequentially("kannst du");
  // The composer it is written in is open: here nothing waits yet.
  await expect(pencil(page, main.name)).toHaveCount(0);

  // On the phone, the channel carries the pencil, and the sidebar counts the draft.
  await expect(pencil(phone, main.name)).toBeVisible({ timeout: ARRIVAL_TIMEOUT_MS });
  await expect(phone.getByTestId("nav-drafts")).toHaveAttribute("data-count", "1");
  await openConversation(phone, main.name);
  await expectField(mainInput(phone)).toHaveValue(`Hallo @${ben.name} kannst du`);
  await expect(pencil(phone, main.name)).toHaveCount(0);
  await writeOn(mainInput(phone), " das ansehen?");

  // The laptop follows as soon as nobody is in its composer any more.
  await input.blur();
  await expectField(input).toHaveValue(`Hallo @${ben.name} kannst du das ansehen?`, { timeout: ARRIVAL_TIMEOUT_MS });

  // Ben has heard nothing of it.
  await expect(bensPage.getByTestId("nav-drafts")).toHaveAttribute("data-count", "0");
  await expectField(mainInput(bensPage)).toHaveValue("");

  // Sent on the phone, it is gone everywhere, and the mention is one.
  await mainInput(phone).press("Enter");
  await expect(bodyAt(bensPage, 1).getByTestId("mention")).toHaveAttribute("data-own", "true");
  await expect(bodyAt(bensPage, 1)).toHaveText(`Hallo @${ben.name} kannst du das ansehen?`);
  await expectField(mainInput(phone)).toHaveValue("");
  await expectField(input).toHaveValue("");
  await openConversation(phone, other.name);
  await expectWaiting(phone, 0);
  await expect(pencil(phone, main.name)).toHaveCount(0);
  await page.reload();
  await expectConversation(page, main.name);
  await expectField(input).toHaveValue("");
});

test("nothing is written over a composer somebody is typing in; the last change wins", async ({ page, newSession }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const phone = await otherDevice(newSession, anna, space, main);

  await mainInput(page).click();
  await mainInput(page).pressSequentially("Vom Laptop");
  await mainInput(phone).click();
  const saved = phone.waitForResponse(
    (response) => DRAFT_PATH.test(response.url()) && response.request().method() === "PUT" && response.ok(),
  );
  const heard = page.waitForResponse((response) => /\/api\/v1\/spaces\/[^/]+\/drafts\?/.test(response.url()));
  await mainInput(phone).pressSequentially("Vom Telefon");
  await saved;
  await heard;
  // The laptop knows the phone's draft by now, but somebody is writing there. So is somebody on the phone.
  await expectField(mainInput(page)).toHaveValue("Vom Laptop");
  await expectField(mainInput(phone)).toHaveValue("Vom Telefon");

  // The last change is the one on the laptop now: it wins, on the phone too once nobody is in the field there.
  await mainInput(page).pressSequentially(", zuletzt");
  await mainInput(phone).blur();
  await expectField(mainInput(phone)).toHaveValue("Vom Laptop, zuletzt", { timeout: ARRIVAL_TIMEOUT_MS });
  await expectField(mainInput(page)).toHaveValue("Vom Laptop, zuletzt");

  // Emptying the composer deletes the draft, also on the other device.
  await mainInput(page).fill("");
  await expectField(mainInput(phone)).toHaveValue("", { timeout: ARRIVAL_TIMEOUT_MS });
});

test("a narrow window follows without its sidebar, and so does a Space that was not shown", async ({
  page,
  newSession,
}) => {
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const phone = await otherDevice(newSession, anna, space, main);
  await phone.setViewportSize({ width: 390, height: 844 });
  // The sidebar is in the drawer now, which is closed.
  await expect(phone.getByTestId("nav-drafts")).toHaveCount(0);

  await mainInput(page).fill("Erster Stand");
  await expectField(mainInput(phone)).toHaveValue("Erster Stand", { timeout: ARRIVAL_TIMEOUT_MS });
  await mainInput(page).fill("Zweiter Stand");
  await mainInput(page).blur();
  await expectField(mainInput(phone)).toHaveValue("Zweiter Stand", { timeout: ARRIVAL_TIMEOUT_MS });
  await writeOn(mainInput(phone), ", vom Telefon");
  await mainInput(phone).blur();
  await expectField(mainInput(page)).toHaveValue("Zweiter Stand, vom Telefon", { timeout: ARRIVAL_TIMEOUT_MS });

  // In another Space the phone does not load what changes here; coming back, it has it before anybody goes on writing.
  await phone.setViewportSize({ width: 1280, height: 720 });
  await createSpace(phone, newSpace());
  const saved = page.waitForResponse(
    (response) => DRAFT_PATH.test(response.url()) && response.request().method() === "PUT" && response.ok(),
  );
  await mainInput(page).fill("Dritter Stand");
  await saved;
  await railItem(phone, space.slug).click();
  await expectInSpace(phone, space);
  await openConversation(phone, main.name);
  await expectField(mainInput(phone)).toHaveValue("Dritter Stand");
});

test("a text typed right before the page goes is saved", async ({ page, newSession }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const other = await createChannel(page, space, `daneben-${unique()}`);
  await openConversation(page, main.name);
  const phone = await otherDevice(newSession, anna, space, other);
  await expectWaiting(phone, 0);
  await mainInput(page).fill("Schnell noch");
  // Away from Nacho at once: nothing of it is there any more to save the draft later.
  await page.goto("about:blank");
  await expect(pencil(phone, main.name)).toBeVisible({ timeout: ARRIVAL_TIMEOUT_MS });
});

test("a draft written without a connection goes to the server once it is back", async ({ page, newSession, guard }) => {
  guard.allowConsole(/net::ERR_INTERNET_DISCONNECTED/);
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const other = await createChannel(page, space, `daneben-${unique()}`);
  await openConversation(page, main.name);
  const phone = await otherDevice(newSession, anna, space, other);
  await expectWaiting(phone, 0);

  await page.context().setOffline(true);
  await mainInput(page).fill("Im Tunnel geschrieben");
  // Longer than the two seconds after which a draft is saved: the attempt has come and gone.
  await page.waitForTimeout(3_000);
  await expectWaiting(phone, 0);
  await expectField(mainInput(page)).toHaveValue("Im Tunnel geschrieben");

  await page.context().setOffline(false);
  await expect(pencil(phone, main.name)).toBeVisible({ timeout: 30_000 });
  await openConversation(phone, main.name);
  await expectField(mainInput(phone)).toHaveValue("Im Tunnel geschrieben");
});

test("signing out loses no draft, and asks when one could not be saved", async ({ page, guard }) => {
  guard.allowSignedOut();
  guard.allowConsole(/net::ERR_FAILED/);
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const input = mainInput(page);
  const onDevice = () => page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.includes("draft")));
  // The views that go must not ask again for what only a session gets: they would show the refusal.
  const afterwards: string[] = [];
  let ended = false;
  page.on("response", (response) => {
    if (response.request().method() === "DELETE" && response.url().endsWith("/api/v1/session")) {
      ended = true;
    }
  });
  page.on("request", (request) => {
    if (ended && request.url().includes("/api/v1/")) {
      afterwards.push(`${request.method()} ${request.url()}`);
    }
  });

  // Signed out right after the last key, long before two seconds have passed.
  await input.fill("Bis gleich");
  await signOut(page);
  expect(await onDevice()).toEqual([]);
  expect(afterwards).toEqual([]);
  ended = false;
  await page.goto("/sign-in");
  await signIn(page, anna);
  await expectShell(page, anna);
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  await expectField(input).toHaveValue("Bis gleich");

  // What cannot be saved would be lost: the person decides.
  await page.route(DRAFT_PATH, (route) => route.abort("failed"));
  await writeOn(input, ", hoffentlich");
  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await cancelAlert(page);
  await expectField(input).toHaveValue("Bis gleich, hoffentlich");
  // A deletion that cannot be saved is lost as well: the draft would be back. The menu is still open.
  await page.keyboard.press("Escape");
  await input.fill("");
  await page.getByTestId("account-menu").click();
  await expectLayersClosed(page);
  await page.getByTestId("sign-out").click();
  await confirmBeforeStepBack(page);
  await expect(page.getByTestId("signed-out")).toBeVisible();
  expect(await onDevice()).toEqual([]);
  expect(afterwards).toEqual([]);
});

test("the overview shows every draft, opens its composer and deletes it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const old = await createChannel(page, space, `alt-${unique()}`);
  await openConversation(page, main.name);
  await mainInput(page).fill("Im Channel");
  await openConversation(page, old.name);
  await mainInput(page).fill("Im alten Channel\n\nmit einem zweiten Absatz");
  await openConversation(page, main.name);
  await expect(pencil(page, old.name)).toBeVisible();
  await expectWaiting(page, 1);

  // The thread has a draft of its own, next to the channel's.
  await expectField(mainInput(page)).toHaveValue("Im Channel");
  await openThread(page, await sendMessage(page, "Wer kommt mit?"));
  await threadInput(page).fill("Ich!");
  await mainInput(page).fill("Im Channel");
  await archiveChannel(page, old);

  await openDrafts(page);
  await expect(page.getByTestId("drafts-list")).toHaveAttribute("data-count", "3");
  await expect(page.getByTestId("nav-drafts")).toHaveAttribute("data-count", "3");
  // The one changed last comes first.
  await expect(page.getByTestId("draft-row").first()).toHaveAttribute("data-conversation-id", main.id);
  const channelsDraft = draftRow(page, main);
  await expect(channelsDraft.getByTestId("draft-target")).toHaveText(main.name);
  await expect(channelsDraft.getByTestId("draft-text")).toHaveText("Im Channel");
  await expect(channelsDraft.getByTestId("draft-time")).toBeVisible();
  await expect(channelsDraft.getByTestId("draft-reply")).toHaveCount(0);
  const threadsDraft = draftRow(page, main, true);
  await expect(threadsDraft.getByTestId("draft-reply")).toBeVisible();
  await expect(threadsDraft.getByTestId("draft-text")).toHaveText("Ich!");

  // Nobody writes in an archived channel any more: its draft is there to copy or to delete.
  const oldDraft = draftRow(page, old);
  await expect(oldDraft.getByTestId("draft-open")).toHaveCount(0);
  await oldDraft.getByTestId("draft-copy").click();
  await expect(page.getByTestId("toast-text-copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "Im alten Channel\n\nmit einem zweiten Absatz",
  );
  await oldDraft.getByTestId("draft-delete").click();
  await cancelAlert(page);
  await oldDraft.getByTestId("draft-delete").click();
  await confirmAlert(page);
  await expect(oldDraft).toHaveCount(0);
  await expectWaiting(page, 2);

  // The thread's draft opens its thread, ready to write on.
  await threadsDraft.getByTestId("draft-open").click();
  await expect(thread(page)).toBeVisible();
  await expect(threadInput(page)).toBeFocused();
  await expectField(threadInput(page)).toHaveValue("Ich!");
  // The channel's composer is open next to it: nothing waits.
  await expectWaiting(page, 0);
  await openDrafts(page);
  await draftRow(page, main).getByTestId("draft-target").click();
  await expectConversation(page, main.name);
  await expect(mainInput(page)).toBeFocused();
  await expectField(mainInput(page)).toHaveValue("Im Channel");

  // Deleted in the overview, a draft is gone from its composer too, also after a reload.
  await openDrafts(page);
  await draftRow(page, main).getByTestId("draft-delete").click();
  await confirmAlert(page);
  await threadsDraft.getByTestId("draft-delete").click();
  await confirmAlert(page);
  await expect(page.getByTestId("drafts-empty")).toBeVisible();
  await expectLayersClosed(page);
  await page.reload();
  await expect(page.getByTestId("drafts-empty")).toBeVisible();
  await openConversation(page, main.name);
  await expectField(mainInput(page)).toHaveValue("");
});

test("where somebody may no longer post, their draft waits on all their devices, to copy or to delete", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage, main } = await spaceWithTwo(page, newSession);
  const channel = await createChannel(page, space, `neues-${unique()}`);
  await joinChannel(bensPage, space, channel);
  await openConversation(page, channel.name);
  await sendMessage(page, "Wer kommt am Montag?");
  await openConversation(bensPage, channel.name);
  const phone = await otherDevice(newSession, ben, space, channel);

  // The channel is restricted before the last keys have reached the server: they still do.
  await attach(bensPage, [textFile("plan.txt", "Montag")]);
  await expect(pending(bensPage, "plan.txt")).toBeVisible();
  await openThread(bensPage, inHistory(bensPage, 1));
  await threadInput(bensPage).fill("Ich!");
  await mainInput(bensPage).fill("Noch nicht fertig");
  await changeChannel(page, channel, { postingRestricted: true });
  const line = bensPage.getByTestId("conversation").getByTestId("posting-notice");
  const text = line.getByTestId("posting-notice-text");
  await expect(text).toHaveValue("Noch nicht fertig");
  await expect(phone.getByTestId("posting-notice-text")).toHaveValue("Noch nicht fertig", {
    timeout: ARRIVAL_TIMEOUT_MS,
  });
  await expect(phone.getByTestId("draft-files-elsewhere")).toHaveAttribute("data-count", "1", {
    timeout: ARRIVAL_TIMEOUT_MS,
  });
  await expect(line.getByTestId("draft-files-elsewhere")).toHaveCount(0);

  await openConversation(phone, main.name);
  await expect(pencil(phone, channel.name)).toBeVisible();
  await expectWaiting(phone, 2);
  await openDrafts(phone);
  const row = draftRow(phone, channel);
  const reply = draftRow(phone, channel, true);
  await expect(row.getByTestId("draft-closed")).toBeVisible();
  await expect(row.getByTestId("draft-copy")).toBeVisible();
  await expect(row.getByTestId("draft-open")).toHaveCount(0);
  // Replying stays open to everybody until the channel closes that too.
  await expect(reply.getByTestId("draft-open")).toBeVisible();
  await changeChannel(page, channel, { repliesRestricted: true });
  await expect(reply.getByTestId("draft-closed")).toBeVisible();
  await expect(reply.getByTestId("draft-open")).toHaveCount(0);

  // Allowed to post, Ben goes on writing.
  await changeChannel(page, channel, { postingRestricted: false });
  await expect(row.getByTestId("draft-open")).toBeVisible();
  await expect(row.getByTestId("draft-closed")).toHaveCount(0);
  await expectField(mainInput(bensPage)).toHaveValue("Noch nicht fertig");
  await changeChannel(page, channel, { postingRestricted: true });
  await expect(row.getByTestId("draft-open")).toHaveCount(0);

  // Deleted there, it goes from the line here too, without focus getting lost.
  await expect(text).toHaveValue("Noch nicht fertig");
  await line.getByTestId("posting-notice-copy").focus();
  await row.getByTestId("draft-delete").click();
  await confirmAlert(phone);
  await expect(row).toHaveCount(0);
  await expect(text).toHaveCount(0);
  await expect(line).toBeFocused();
});

test("files stay on the device; the others say that some wait there", async ({ page, newSession }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  const phone = await otherDevice(newSession, anna, space, main);

  await attach(page, [textFile("protokoll.txt", "Montag")]);
  await expect(pending(page, "protokoll.txt")).toBeVisible();
  await mainInput(page).fill("Das Protokoll");
  const note = phone.getByTestId("composer").getByTestId("draft-files-elsewhere");
  await expect(note).toHaveAttribute("data-count", "1", { timeout: ARRIVAL_TIMEOUT_MS });
  await expectField(mainInput(phone)).toHaveValue("Das Protokoll");
  // Where the file is, it shows itself.
  await expect(page.getByTestId("draft-files-elsewhere")).toHaveCount(0);
  await openDrafts(phone);
  await expect(draftRow(phone, main).getByTestId("draft-files-elsewhere")).toHaveAttribute("data-count", "1");

  // Taken away there, none waits any more.
  await pending(page, "protokoll.txt").getByTestId("pending-attachment-remove").click();
  await expect(draftRow(phone, main).getByTestId("draft-files-elsewhere")).toHaveCount(0, {
    timeout: ARRIVAL_TIMEOUT_MS,
  });
  await expect(draftRow(phone, main).getByTestId("draft-text")).toHaveText("Das Protokoll");

  // Deleting the draft in the overview deletes what is attached to it here, and says so first.
  await attach(page, [textFile("anhang.txt", "Dienstag")]);
  await expect(pending(page, "anhang.txt")).toBeVisible();
  await openDrafts(page);
  await draftRow(page, main).getByTestId("draft-delete").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("angehängt");
  await confirmAlert(page);
  await openConversation(page, main.name);
  await expectField(mainInput(page)).toHaveValue("");
  await expect(pending(page, "anhang.txt")).toHaveCount(0);
});

test("a draft that an older version left on the device goes to the server once", async ({ page, newSession }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // A second Space, in which the person is when the new version loads: the draft finds its own.
  const elsewhere = await createSpace(page, newSpace());
  // As the version before wrote it: without its Space.
  await page.evaluate(
    async ({ conversationId }) => {
      const response = await fetch("/api/v1/bootstrap");
      const { account } = (await response.json()) as { account: { id: string } };
      window.localStorage.setItem(
        `nacho-${account.id}-draft:${conversationId}`,
        JSON.stringify({ text: "Von früher", picks: [], ranges: [] }),
      );
    },
    { conversationId: main.id },
  );
  await page.reload();
  await expect(page.getByTestId("space-name")).toHaveText(elsewhere.name);

  const phone = await otherDevice(newSession, anna, space, main);
  await expectField(mainInput(phone)).toHaveValue("Von früher", { timeout: ARRIVAL_TIMEOUT_MS });
  // Deleted on the phone, it does not come back from the device it was on.
  const deleted = phone.waitForResponse(
    (response) => DRAFT_PATH.test(response.url()) && response.request().method() === "DELETE" && response.ok(),
  );
  await mainInput(phone).fill("");
  await deleted;
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  await expectField(mainInput(page)).toHaveValue("");
});

test("beyond the limit a draft stays on the device, and the overview says so", async ({ page }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // Drafts in two hundred conversations would take minutes; the server's own test counts to its limit.
  const changedAt = new Date(Date.now() - 60_000).toISOString();
  await page.route(/\/api\/v1\/spaces\/[^/]+\/drafts\?/, (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 200 }, (_, index) => ({
          conversationId: randomUUID(),
          threadRootId: null,
          text: `Entwurf ${index + 1}`,
          mentions: [],
          fileCount: 0,
          version: randomUUID(),
          changedAt,
        })),
        nextCursor: null,
      },
    }),
  );
  await page.goto(`/s/${space.slug}/c/${main.id}`);
  await expectConversation(page, main.name);
  await mainInput(page).fill("Einer zu viel");
  await openDrafts(page);
  await expect(page.getByTestId("drafts-list")).toHaveAttribute("data-count", "201");
  await expect(page.getByTestId("drafts-full")).toBeVisible();
  await expect(draftRow(page, main).getByTestId("draft-only-here")).toBeVisible();
  await page.reload();
  await expect(draftRow(page, main).getByTestId("draft-text")).toHaveText("Einer zu viel");
  await openConversation(page, main.name);
  await expectField(mainInput(page)).toHaveValue("Einer zu viel");
});
