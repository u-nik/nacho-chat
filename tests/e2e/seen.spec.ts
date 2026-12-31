import type { Locator, Page } from "@playwright/test";
import { expectAccessible } from "./support/accessibility.ts";
import { addMember, confirmAlert, openProfile, openView, type SpaceSeed, signUp } from "./support/app.ts";
import {
  type Conversation,
  call,
  conversationLink,
  history,
  messageAt,
  openDirect,
  openMessageMenu,
  ownMemberId,
  readState,
  sendMessage,
  setFocused,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { openThread, replyInThread, replyToBoth, thread } from "./support/interaction.ts";
import { newPerson } from "./support/person.ts";

// What the others have seen of one's own direct messages (docs/specification.md 3.13).

const HISTORY = '[data-testid="message-history"]';

/** The mark at the right edge of a message. */
function markAt(page: Page, seq: number): Locator {
  return messageAt(page, seq).getByTestId("message-seen-mark");
}

/** All marks of the history, as "place: kind", from top to bottom. */
function marks(page: Page): Promise<string[]> {
  return history(page)
    .getByTestId("message")
    .evaluateAll((rows) =>
      rows.flatMap((row) => {
        const mark = row.querySelector('[data-testid="message-seen-mark"]');
        return mark === null ? [] : [`${row.getAttribute("data-seq")}: ${mark.getAttribute("data-kind")}`];
      }),
    );
}

/** What the server says the others have seen of the person's own messages, by the number of the newest one. */
async function seenAtServer(page: Page, space: SpaceSeed, conversation: Conversation): Promise<number[]> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}`;
  const { membership } = await call<{ membership: { seen?: { others: { lastSeenSeq: number }[] } } }>(
    page,
    "GET",
    path,
  );
  expect(membership.seen, `somebody learns in ${space.slug} what was seen`).toBeDefined();
  return (membership.seen?.others ?? []).map((other) => other.lastSeenSeq);
}

/** Opens the conversation from the sidebar; `focused` false: with another window in front of it. */
async function openAt(page: Page, space: SpaceSeed, conversation: Conversation, focused = true): Promise<void> {
  if (!focused) {
    await setFocused(page, false);
  }
  await page.locator(`[data-testid="conversation-link"][data-conversation-id="${conversation.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space.slug}/c/${conversation.id}`));
  await expect(history(page)).toHaveAttribute("data-ready", "true");
}

/** Switches in the profile whether others learn what the person has seen. */
async function shareSeen(page: Page, space: SpaceSeed, share: boolean): Promise<void> {
  await openProfile(page);
  const shown = page.getByTestId("profile-show-seen");
  await expect(shown).toBeChecked({ checked: !share });
  await shown.click();
  await expect(shown).toBeChecked({ checked: share });
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("toast-profile-saved")).toBeVisible();
  // The profile has no sidebar: back to the space, and to its channel.
  await page.goto(`/s/${space.slug}`);
}

/** Switches for the whole space whether direct messages show what was seen, as another tab of its owner would. */
async function showInSpace(page: Page, space: SpaceSeed, shown: boolean): Promise<void> {
  const list = await call<{ items: { id: string; slug: string; etag: string }[] }>(
    page,
    "GET",
    "/api/v1/spaces?limit=100",
  );
  const entry = list.items.find((candidate) => candidate.slug === space.slug);
  expect(entry, `${space.slug} is among the spaces of the person`).toBeDefined();
  await call(page, "PATCH", `/api/v1/spaces/${entry?.id}`, { settings: { showSeen: shown } }, entry?.etag);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the eye comes once the other person has the message in front of them (${colorScheme})`, async ({
    page,
    newSession,
  }) => {
    const { space, bensPage } = await spaceWithTwo(page, newSession);
    await page.emulateMedia({ colorScheme });
    const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
    await openAt(page, space, direct);
    await openAt(bensPage, space, direct, false);

    // Ben has the conversation open behind another window.
    const first = await sendMessage(page, "Passt dir 14 Uhr?");
    await expect(markAt(page, 1)).toHaveAttribute("data-kind", "sent");
    await expect(markAt(page, 1)).toHaveText("Gesendet");
    await expect(messageAt(bensPage, 1)).toBeVisible();
    const before = await first.boundingBox();
    await expectAccessible(page, HISTORY);
    // Ben's page has shown it for longer than it waits before it reports what is in view.
    await bensPage.waitForTimeout(1_000);
    expect(await seenAtServer(page, space, direct)).toEqual([]);
    await expect(markAt(page, 1)).toHaveAttribute("data-kind", "sent");

    await setFocused(bensPage, true);
    await expect(markAt(page, 1)).toHaveAttribute("data-kind", "seen");
    await expect(markAt(page, 1)).toHaveText("Gesehen");
    await expect(markAt(page, 1)).toHaveAttribute("title", "Gesehen");
    expect(await first.boundingBox()).toEqual(before);
    await expectAccessible(page, HISTORY);

    // A newer one gets the check mark, and the eye stays where it is; also with a message of Ben in between.
    await sendMessage(bensPage, "Ja");
    await setFocused(bensPage, false);
    await sendMessage(page, "Dann bis gleich");
    await expect.poll(() => marks(page)).toEqual(["1: seen", "3: sent"]);
    await setFocused(bensPage, true);
    await expect.poll(() => marks(page)).toEqual(["3: seen"]);

    // Ben learns whether Anna has seen his message, and nothing about hers.
    await expect.poll(() => marks(bensPage)).toEqual(["2: seen"]);
  });
}

test("marking as read says nothing, and marking as unread takes nothing back", async ({ page, newSession }) => {
  const { anna, space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openAt(page, space, direct);
  await sendMessage(page, "Schaust du mal?");

  // Ben is in the channel and marks his direct messages as read from the menu of their section.
  const link = conversationLink(bensPage, anna.name);
  await expect(link).toHaveAttribute("data-unread", "1");
  await bensPage.getByTestId("direct-list-menu").click();
  await bensPage.getByTestId("direct-list-mark-read").click();
  await confirmAlert(bensPage);
  await expect(link).toHaveAttribute("data-unread", "0");
  // The sidebar shows it at once; what counts is that the server has it.
  await expect.poll(() => readState(bensPage, direct)).toEqual({ lastReadSeq: 1, unreadCount: 0 });
  expect(await seenAtServer(page, space, direct)).toEqual([]);
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "sent");

  // Only now he opens it: nothing is unread, and Anna learns that he has seen it.
  await openAt(bensPage, space, direct);
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "seen");

  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await bensPage.getByTestId("message-mark-unread").click();
  await expect(link).toHaveAttribute("data-unread", "1");
  await page.reload();
  await expect(history(page)).toHaveAttribute("data-ready", "true");
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "seen");
});

test("seeing a message neither acknowledges it nor opens it, and acknowledging says nothing about seeing", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  const settings = `/api/v1/spaces/${direct.spaceId}`;
  const { etag } = await call<{ etag: string }>(page, "GET", settings);
  await call(page, "PATCH", settings, { settings: { selfDeletingMessages: true } }, etag);
  const messages = `${settings}/conversations/${direct.id}/messages`;
  const post = (content: object) =>
    call<{ id: string }>(page, "POST", messages, { clientId: crypto.randomUUID(), ...content });
  const asked = await post({ body: "Heute Abend ist Wartung", priority: "urgent", acknowledgementRequested: true });
  const covered = await post({ body: "Der Code ist 4711", selfDeleting: { readableSeconds: 600 } });
  const unanswered = await post({ body: "Morgen noch einmal", acknowledgementRequested: true });
  await openAt(page, space, direct);
  await expect.poll(() => marks(page)).toEqual(["3: sent"]);

  // Ben confirms the first one from somewhere else: he has not had it in front of him.
  await call(bensPage, "PUT", `${messages}/${asked.id}/acknowledgement`);
  await expect(messageAt(page, 1).getByTestId("acknowledgement")).toHaveAttribute("data-count", "1");
  expect(await seenAtServer(page, space, direct)).toEqual([]);

  await openAt(bensPage, space, direct);
  await expect.poll(() => marks(page)).toEqual(["3: seen"]);
  // He has seen all of them. The covered one is not opened for that, nor the last one acknowledged.
  await expect(messageAt(bensPage, 2).getByTestId("self-deleting")).toHaveAttribute("data-state", "covered");
  await expect(messageAt(bensPage, 3).getByTestId("acknowledge")).toHaveAttribute("aria-pressed", "false");
  const openings = await call<{ opened: number }>(page, "GET", `${messages}/${covered.id}/openings`);
  expect(openings.opened).toBe(0);
  const given = await call<{ items: unknown[] }>(
    page,
    "GET",
    `${messages}/${unanswered.id}/acknowledgements?state=given`,
  );
  expect(given.items).toEqual([]);
});

test("a reply that is only in its thread has no mark; one that was also sent to the conversation has", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openAt(page, space, direct);
  const root = await sendMessage(page, "Der Entwurf");
  await openThread(page, root);
  await replyInThread(page, "Nur im Thread");
  await expect.poll(() => marks(page)).toEqual(["1: sent"]);
  await expect(thread(page).getByTestId("message-seen-mark")).toHaveCount(0);
  await replyToBoth(page, "Auch hier");
  await expect.poll(() => marks(page)).toEqual(["2: sent"]);
  await openAt(bensPage, space, direct);
  await expect.poll(() => marks(page)).toEqual(["2: seen"]);
});

test("in a group the eye waits for everybody, and the menu names who has seen it so far, by keyboard", async ({
  page,
  newSession,
}) => {
  const { ben, space, bensPage } = await spaceWithTwo(page, newSession);
  const carla = newPerson();
  const carlasPage = await newSession();
  await signUp(carlasPage, carla);
  await addMember(page, carlasPage, space);
  const [bensId, carlasId] = [await ownMemberId(bensPage, space), await ownMemberId(carlasPage, space)];
  const group = await openDirect(page, space, [bensId, carlasId]);
  await openAt(page, space, group);
  const message = await sendMessage(page, "Wer bringt Kuchen mit?");
  const dialog = page.getByTestId("seen-dialog");
  const names = () => dialog.getByTestId("seen-member-name").allTextContents();

  // The menu opens on the message with the keyboard, and the dialog gives the focus back to it.
  const menu = message.getByTestId("message-menu");
  const open = async () => {
    await menu.focus();
    await page.keyboard.press("Enter");
    const entry = page.getByTestId("message-show-seen");
    await expect(entry).toHaveText("Gesehen von …");
    await entry.press("Enter");
    await expect(dialog).toBeVisible();
  };
  await open();
  await expect(dialog.getByTestId("seen-empty")).toBeVisible();
  await expect(dialog.getByTestId("seen-not-everybody")).toHaveCount(0);

  // Ben sees it while the list is open: he joins it, and the message still has the check mark.
  await openAt(bensPage, space, group);
  await expect.poll(names).toEqual([ben.name]);
  await expectAccessible(page, '[data-testid="seen-dialog"]');
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "sent");

  // Whoever has not written it learns nothing: no mark, and no entry in the menu.
  await openMessageMenu(bensPage, messageAt(bensPage, 1));
  await expect(bensPage.getByTestId("message-show-seen")).toHaveCount(0);
  await bensPage.keyboard.press("Escape");
  await expect.poll(() => marks(bensPage)).toEqual([]);

  await openAt(carlasPage, space, group);
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "everybody");
  await expect(markAt(page, 1)).toHaveText("Von allen gesehen");

  // Carla keeps it to herself from now on: the eye goes, also from what she had seen, and no name says why.
  await shareSeen(carlasPage, space, false);
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "sent");
  await open();
  await expect.poll(names).toEqual([ben.name]);
  await expect(dialog.getByTestId("seen-not-everybody")).toBeVisible();
  await expect(dialog).not.toContainText(carla.name);

  // Where nobody learns it any more, the list closes, and it does not open by itself once somebody does again.
  await showInSpace(page, space, false);
  await expect(dialog).toBeHidden();
  await expect.poll(() => marks(page)).toEqual([]);
  await showInSpace(page, space, true);
  await expect.poll(() => marks(page)).toEqual(["1: sent"]);
  await expect(dialog).toBeHidden();

  // Deleted in another window: the button that opened the list is gone, and the focus stays in the conversation.
  await open();
  const id = await message.getAttribute("data-message-id");
  await call(page, "DELETE", `/api/v1/spaces/${group.spaceId}/conversations/${group.id}/messages/${id}`);
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("history-scroller")).toBeFocused();
});

test("a message on its way has no mark, and the marks move on once the server has it", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openAt(page, space, direct);
  await sendMessage(page, "eins");
  await expect.poll(() => marks(page)).toEqual(["1: sent"]);

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/messages$/, async (route) => {
    if (route.request().method() === "POST") {
      await held;
    }
    await route.fallback();
  });
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("zwei");
  await page.keyboard.press("Enter");
  const outgoing = page.getByTestId("outgoing-message");
  await expect(outgoing).toBeVisible();
  await expect(outgoing.getByTestId("message-seen-mark")).toHaveCount(0);
  expect(await marks(page)).toEqual(["1: sent"]);
  release();
  await expect.poll(() => marks(page)).toEqual(["2: sent"]);
});

test("whoever keeps it to themselves shows nothing and sees nothing, and a space can do without it", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openAt(page, space, direct);
  await openAt(bensPage, space, direct);
  await sendMessage(page, "eins");
  await sendMessage(bensPage, "zwei");
  await expect.poll(() => marks(page)).toEqual(["1: seen"]);
  await expect.poll(() => marks(bensPage)).toEqual(["2: seen"]);

  // Anna's page hears of it at once; Ben sees none of his own any more.
  await shareSeen(bensPage, space, false);
  await expect.poll(() => marks(page)).toEqual(["1: sent"]);
  await openAt(bensPage, space, direct);
  await expect(messageAt(bensPage, 2)).toBeVisible();
  await expect.poll(() => marks(bensPage)).toEqual([]);

  // Switched on again, he shows it for what he has in front of him from now on.
  await shareSeen(bensPage, space, true);
  await openAt(bensPage, space, direct);
  await expect.poll(() => marks(page)).toEqual(["1: seen"]);
  await expect.poll(() => marks(bensPage)).toEqual(["2: seen"]);

  // The space switches it off for everybody, and both pages follow.
  await openView(page, "settings");
  const shown = page.getByTestId("setting-showSeen");
  await expect(shown).toBeChecked();
  await shown.click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect.poll(() => marks(bensPage)).toEqual([]);
  await openAt(page, space, direct);
  await expect(messageAt(page, 1)).toBeVisible();
  await expect.poll(() => marks(page)).toEqual([]);
});

test("news of what was seen from before somebody switched it off or on: the page asks the server", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  // From its next load on, Anna's page gets this news only when the test passes it on, and misses another kind at will.
  const held: (() => void)[] = [];
  let missed = "";
  await page.routeWebSocket(/\/ws$/, (socket) => {
    socket.connectToServer().onMessage((message) => {
      const type = typeof message === "string" ? (JSON.parse(message) as { type?: string }).type : undefined;
      if (type === "seen.updated") {
        held.push(() => socket.send(message));
      } else if (type !== missed) {
        socket.send(message);
      }
    });
  });
  await page.reload();
  await openAt(page, space, direct);
  await sendMessage(page, "eins");
  await openAt(bensPage, space, direct);
  await expect.poll(() => held.length).toBe(1);
  const asked = () =>
    page.waitForResponse((response) => new URL(response.url()).pathname.endsWith(`/conversations/${direct.id}`));
  const letIn = async () => {
    const answer = asked();
    held.shift()?.();
    await answer;
  };
  // The page hears of the switch and loads the conversation again. Only then comes the news from before it.
  const reloaded = asked();
  await shareSeen(bensPage, space, false);
  await reloaded;
  await letIn();
  await page.waitForTimeout(500);
  expect(await marks(page)).toEqual(["1: sent"]);

  await shareSeen(bensPage, space, true);
  await openAt(bensPage, space, direct);
  await expect.poll(() => held.length).toBe(1);
  await letIn();
  await expect.poll(() => marks(page)).toEqual(["1: seen"]);

  // Anna switches it off and on again elsewhere, and her page has not heard of the second yet.
  const switchOwn = async (showSeen: boolean) => {
    const { etag } = await call<{ etag: string }>(page, "GET", "/api/v1/account");
    await call(page, "PATCH", "/api/v1/account", { showSeen }, etag);
  };
  await switchOwn(false);
  await expect.poll(() => marks(page)).toEqual([]);
  missed = "conversations.changed";
  await switchOwn(true);
  await sendMessage(page, "zwei");
  await expect.poll(() => held.length).toBe(1);
  expect(await marks(page)).toEqual([]);
  await letIn();
  await expect.poll(() => marks(page)).toEqual(["2: seen"]);
});

test("in a narrow window the mark stands beside the text and the actions", async ({ page, newSession }) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const direct = await openDirect(page, space, [await ownMemberId(bensPage, space)]);
  await openAt(page, space, direct);
  await openAt(bensPage, space, direct, false);
  // One word after the other fills the line up to its end, wherever that is.
  const long = await sendMessage(page, "Wort ".repeat(60).trim());
  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await long.hover();
    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      expect(found).not.toBeNull();
      return found ?? { x: 0, y: 0, width: 0, height: 0 };
    };
    const [row, mark, text, actions] = [
      await box(long),
      await box(markAt(page, 1)),
      await box(long.getByTestId("message-body")),
      await box(long.getByTestId("message-actions")),
    ];
    expect(mark.x, `beside the text at ${width} px`).toBeGreaterThanOrEqual(text.x + text.width);
    expect(mark.x, `beside the actions at ${width} px`).toBeGreaterThanOrEqual(actions.x + actions.width);
    expect(mark.x + mark.width, `inside the row at ${width} px`).toBeLessThanOrEqual(row.x + row.width);
    // On the last line of the text.
    expect(mark.y).toBeGreaterThan(text.y + text.height - 24);
  }
  const before = await long.boundingBox();
  await setFocused(bensPage, true);
  await expect(markAt(page, 1)).toHaveAttribute("data-kind", "seen");
  expect(await long.boundingBox()).toEqual(before);
});
