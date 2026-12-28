import { openView } from "./support/app.ts";
import {
  call,
  conversationLink,
  expectConversation,
  type Message,
  messageAt,
  openConversation,
  ownMemberId,
  postMessages,
  postReplies,
  spaceWithTwo,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, replyAt, thread } from "./support/interaction.ts";
import { keywordMatches, saveKeywords } from "./support/keywords.ts";
import {
  expectSettled,
  fakeBrowser,
  knownTo,
  recordIn,
  setLooking,
  shownIn,
  workerOf,
} from "./support/notifications.ts";

test("a message with one of the person's keywords notifies them and highlights the word", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await fakeBrowser(bensPage, { access: "granted" });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await saveKeywords(bensPage, ["Rechnung", "release notes"]);
  await expect(bensPage.getByTestId("toast-keywords-saved")).toBeVisible();
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  await setLooking(worker, false);

  // The channel reports only mentions: the keyword comes through, the word that only begins like it does not.
  const [other, invoice] = await postMessages(page, main, ["Rechnungen", "Die **RECHNUNG** ist da"]);
  await expect.poll(() => shownIn(worker)).toHaveLength(1);
  const [shown] = await shownIn(worker);
  expect(shown).toMatchObject({
    title: `${anna.name} in #${main.name} (${space.name}): Rechnung`,
    tag: invoice?.id,
  });
  await expectSettled(worker);
  expect(await knownTo(worker)).not.toContain(other?.id);
  // It counts as unread like every message, but not as a mention.
  const link = conversationLink(bensPage, main.name);
  await expect(link).toHaveAttribute("data-unread", "2");
  await expect(link).toHaveAttribute("data-mentions", "0");

  // The word is marked as it was written, and not by its color alone; for Anna it is a word like any other.
  await openConversation(bensPage, main.name);
  const match = keywordMatches(messageAt(bensPage, invoice?.seq ?? 0));
  await expect(match).toHaveText("RECHNUNG");
  await expect(match).toHaveCSS("text-decoration-line", "underline");
  await expect(messageAt(bensPage, other?.seq ?? 0)).toContainText("Rechnungen");
  await expect(keywordMatches(messageAt(bensPage, other?.seq ?? 0))).toHaveCount(0);
  await expect(messageAt(page, invoice?.seq ?? 0)).toBeVisible();
  await expect(keywordMatches(page)).toHaveCount(0);

  // Ben's own messages notify him of nothing, and code does not count: neither is marked.
  const [own] = await postMessages(bensPage, main, ["Meine Rechnung"]);
  const [code, both] = await postMessages(page, main, ["`Rechnung`", "Release\nNotes und Rechnung"]);
  await expect(keywordMatches(messageAt(bensPage, both?.seq ?? 0))).toHaveText([/^Release\s*Notes$/, "Rechnung"]);
  for (const plain of [own, code]) {
    await expect(messageAt(bensPage, plain?.seq ?? 0)).toContainText("Rechnung");
    await expect(keywordMatches(messageAt(bensPage, plain?.seq ?? 0))).toHaveCount(0);
  }
});

test("a reply in a thread the person does not follow notifies them of a keyword, and they still do not follow it", async ({
  page,
  newSession,
}) => {
  const { bensPage, main } = await spaceWithTwo(page, newSession);
  await fakeBrowser(bensPage, { access: "granted" });
  await bensPage.reload();
  await expectConversation(bensPage, main.name);
  await saveKeywords(bensPage, ["Budget"]);
  const worker = await workerOf(bensPage);
  await recordIn(worker);
  await setLooking(worker, false);

  const [root] = await postMessages(page, main, ["Wer schaut sich das an?"]);
  if (root === undefined) {
    throw new Error("No message");
  }
  const [reply] = await postReplies(page, main, root, ["Erst das Budget klären"]);
  await expect.poll(async () => (await shownIn(worker)).map((shown) => shown.tag)).toEqual([reply?.id]);

  await openConversation(bensPage, main.name);
  await openThread(bensPage, inHistory(bensPage, root.seq));
  await expect(keywordMatches(replyAt(bensPage, 1))).toHaveText("Budget");
  await expect(thread(bensPage).getByTestId("thread-follow")).toHaveAttribute("data-following", "false");
});

test("the activity says that a message has a keyword, and leads to it", async ({ page, newSession }) => {
  const { anna, bensPage, main } = await spaceWithTwo(page, newSession);
  await saveKeywords(bensPage, ["Budget"]);
  await bensPage.getByTestId("nav-activity").click();
  await expect(bensPage.getByTestId("activity-empty")).toBeVisible();
  const entryOf = (message: Message | undefined) =>
    bensPage.locator(`[data-testid="activity-entry"][data-message-id="${message?.id}"]`);

  const [root] = await postMessages(page, main, ["Das Budget steht"]);
  await expect(entryOf(root)).toHaveAttribute("data-kind", "keyword");
  await expect(entryOf(root)).toHaveAttribute("data-unread", "true");
  await expect(entryOf(root).getByTestId("activity-what")).toHaveText(
    `${anna.name} hat eines deiner Schlüsselwörter geschrieben`,
  );
  const [reply] = await postReplies(page, main, root as Message, ["Reicht das Budget?"]);
  await expect(entryOf(reply).getByTestId("activity-what")).toHaveText(
    `${anna.name} hat in einem Thread eines deiner Schlüsselwörter geschrieben`,
  );
  // It is no mention: neither the counter nor the tab knows it.
  await expect(bensPage.getByTestId("nav-activity")).toHaveAttribute("data-unread", "0");
  await bensPage.getByTestId("activity-tab-mentions").click();
  await expect(bensPage.getByTestId("activity-empty")).toBeVisible();
  await bensPage.getByTestId("activity-tab-all").click();

  // A reply opens in its thread, which Ben does not follow, and is read there. The page says so a moment later.
  await entryOf(reply).click();
  await expect(thread(bensPage)).toHaveAttribute("data-root-id", root?.id ?? "");
  await expect(keywordMatches(replyAt(bensPage, 1))).toHaveText("Budget");
  const unread = `/api/v1/spaces/${main.spaceId}/activity?unread=true`;
  await expect.poll(async () => (await call<{ items: unknown[] }>(bensPage, "GET", unread)).items.length).toBe(0);
  await bensPage.getByTestId("nav-activity").click();
  await expect(entryOf(reply)).toHaveAttribute("data-unread", "false");
  await expect(entryOf(root)).toHaveAttribute("data-unread", "false");
});

test("an edit that names whom a keyword had notified makes a mention of it, and the counter says so", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await saveKeywords(bensPage, ["Budget"]);
  await bensPage.getByTestId("nav-activity").click();
  const [root] = await postMessages(page, main, ["Wer schaut sich das an?"]);
  const [reply] = await postReplies(page, main, root as Message, ["Erst das Budget klären"]);
  const entry = bensPage.locator(`[data-testid="activity-entry"][data-message-id="${reply?.id}"]`);
  await expect(entry).toHaveAttribute("data-kind", "keyword");
  await expect(bensPage.getByTestId("nav-activity")).toHaveAttribute("data-unread", "0");

  // The notification stays the one there is, so no other announces the mention.
  const path = `/api/v1/spaces/${main.spaceId}/conversations/${main.id}/messages/${reply?.id}`;
  await call(page, "PATCH", path, { body: `<@${await ownMemberId(bensPage, space)}> erst das Budget klären` });
  await expect(entry).toHaveAttribute("data-kind", "mention");
  await expect(entry.getByTestId("activity-what")).toHaveText(`${anna.name} hat dich in einem Thread erwähnt`);
  await expect(bensPage.getByTestId("nav-activity")).toHaveAttribute("data-unread", "1");
});

test("an entry that breaks a rule says which one, and nothing is saved until it is gone", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  await openView(bensPage, "notifications");
  const input = bensPage.getByTestId("keywords-input");
  const error = bensPage.getByTestId("keywords-input-error");
  const submit = bensPage.getByTestId("keywords-submit");
  await expect(submit).toBeDisabled();
  await input.fill("Rechnung\nC++\ndas Ende vom Lied");
  await expect(error).toHaveCount(0);
  await submit.click();
  await expect(error).toContainText("„C++“ ist zu kurz");
  await expect(error).toContainText("„das Ende vom Lied“ hat mehr als 3 Wörter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(bensPage.getByTestId("keyword-form")).toHaveAttribute("data-unsaved", "");

  // A comma parts keywords like a new line; entries that match the same are saved once.
  await input.fill("Rechnung, Go-live\ngo live");
  await expect(error).toHaveCount(0);
  await submit.click();
  await expect(bensPage.getByTestId("toast-keywords-saved")).toBeVisible();
  await expect(input).toHaveValue("Rechnung\nGo-live");
  await bensPage.reload();
  await expect(input).toHaveValue("Rechnung\nGo-live");
});

test("the keywords changed in one tab apply in the others, and a form with input of its own asks", async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  const [message] = await postMessages(page, main, ["Rechnung und Budget"]);
  const matches = keywordMatches(messageAt(bensPage, message?.seq ?? 0));
  await expect(messageAt(bensPage, message?.seq ?? 0)).toBeVisible();
  await expect(matches).toHaveCount(0);

  const second = await bensPage.context().newPage();
  await second.goto(`/s/${space.slug}/notifications`);
  await expect(second.getByTestId("keyword-form")).toBeVisible();
  await saveKeywords(second, ["Rechnung"]);
  await expect(matches).toHaveText(["Rechnung"]);

  // Both tabs are in the form now; the first one saves while the second has input.
  await openView(bensPage, "notifications");
  const input = second.getByTestId("keywords-input");
  await input.fill("Rechnung\nTermin");
  await saveKeywords(bensPage, ["Budget"]);
  await expect(second.getByTestId("conflict-notice")).toBeVisible();
  await expect(second.getByTestId("keywords-submit")).toBeDisabled();
  await second.getByTestId("conflict-discard").click();
  await expect(input).toHaveValue("Budget");
  await openConversation(second, main.name);
  await expect(keywordMatches(messageAt(second, message?.seq ?? 0))).toHaveText(["Budget"]);
  await second.close();
});
