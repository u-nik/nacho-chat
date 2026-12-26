import { openView } from "./support/app.ts";
import {
  conversationLink,
  expectConversation,
  messageAt,
  openConversation,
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
  await expect(keywordMatches(messageAt(bensPage, other?.seq ?? 0))).toHaveCount(0);
  await expect(messageAt(page, invoice?.seq ?? 0)).toBeVisible();
  await expect(keywordMatches(page)).toHaveCount(0);

  // Ben's own messages notify him of nothing, and code does not count: neither is marked.
  const [own] = await postMessages(bensPage, main, ["Meine Rechnung"]);
  const [code, both] = await postMessages(page, main, ["`Rechnung`", "Release\nNotes und Rechnung"]);
  await expect(keywordMatches(messageAt(bensPage, both?.seq ?? 0))).toHaveText([/^Release\s*Notes$/, "Rechnung"]);
  await expect(keywordMatches(messageAt(bensPage, own?.seq ?? 0))).toHaveCount(0);
  await expect(keywordMatches(messageAt(bensPage, code?.seq ?? 0))).toHaveCount(0);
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
