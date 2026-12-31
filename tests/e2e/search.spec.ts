import { apiError, createSpace, openView, signUp, spacePath } from "./support/app.ts";
import {
  createChannel,
  expectConversation,
  mainChannel,
  messageAt,
  numbered,
  openConversation,
  ownMemberId,
  postMessages,
  postReplies,
  searchBodies,
  sendMessage,
  spaceWithTwo,
  untilFound,
} from "./support/chat.ts";
import { attach, pending, textFile } from "./support/files.ts";
import { expectField } from "./support/composer.ts";
import { expect, test } from "./support/fixtures.ts";
import { inHistory, openThread, replyAt, replyInThread, shortcut, suggestion } from "./support/interaction.ts";
import { newPerson } from "./support/sign-in.ts";

// The search of a Space.
const SEARCH_PATH = /^\/api\/v1\/spaces\/[^/]+\/messages$/;
// The members of a Space.
const MEMBERS_PATH = /^\/api\/v1\/spaces\/[^/]+\/members$/;
// One member of a Space.
const MEMBER_PATH = /^\/api\/v1\/spaces\/[^/]+\/members\/[^/]+$/;

test("the search finds words in every form of their stem, highlights them and leads to the message", { tag: "@stores" }, async ({
  page,
  newSession,
}) => {
  const { space, bensPage, main } = await spaceWithTwo(page, newSession);
  await postMessages(page, main, ["Der Bericht ist fertig", "Wir sehen uns morgen"]);
  await postMessages(bensPage, main, ["Die **Berichte** lese ich später"]);
  await expect(messageAt(page, 3)).toBeVisible();
  await openThread(page, inHistory(page, 1));
  const reply = await replyInThread(page, "Zum Bericht noch eine Frage");
  const replyId = await reply.getAttribute("data-message-id");
  await untilFound(page, main.spaceId, "bericht", 3);

  await openView(page, "search");
  await expect(page).toHaveTitle(new RegExp(` · ${space.name} · Nacho$`));
  const input = page.getByTestId("search-input");
  await expect(input).toBeFocused();
  await expect(page.getByTestId("search-start")).toBeVisible();

  // The search runs on submit; afterwards the search is in the address.
  await input.fill("bericht");
  await expect(page.getByTestId("search-start")).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=bericht$/);
  const hits = page.getByTestId("search-hit");
  await expect(hits).toHaveCount(3);
  await expect(page.getByTestId("search-results")).toHaveAttribute("data-complete", "true");
  await expect(page.getByTestId("search-count")).toContainText("3");

  // The newest hit first; the word is highlighted as it appears in the text, also inside formatting.
  await expect(hits.nth(0).getByTestId("message-body")).toHaveText("Zum Bericht noch eine Frage");
  await expect(hits.nth(0).getByTestId("search-hit-reply")).toBeVisible();
  await expect(hits.nth(0).getByTestId("search-match")).toHaveText("Bericht");
  await expect(hits.nth(1).getByTestId("message-body")).toHaveText("Die Berichte lese ich später");
  await expect(hits.nth(1).getByTestId("search-match")).toHaveText("Berichte");
  await expect(hits.nth(1).getByTestId("search-hit-reply")).toHaveCount(0);
  await expect(hits.nth(2).getByTestId("search-match")).toHaveText("Bericht");
  await expect(hits.nth(2).getByTestId("search-match")).toHaveCount(1);

  // The search survives a reload: it is in the address.
  await page.reload();
  await expect(page.getByTestId("search-input")).toHaveValue("bericht");
  await expect(hits).toHaveCount(3);

  // A hit leads to the message; a reply opens its thread.
  await hits.nth(0).getByTestId("search-hit-link").click();
  await expectConversation(page, main.name);
  await expect(replyAt(page, 1)).toHaveAttribute("data-message-id", replyId ?? "");
  await expect(replyAt(page, 1)).toHaveAttribute("data-highlighted", "true");

  // Going back, the search is as it was.
  await page.goBack();
  await expect(page.getByTestId("search-input")).toHaveValue("bericht");
  await expect(hits).toHaveCount(3);

  // The beginning of the last word finds the whole one, which is highlighted.
  await page.getByTestId("search-input").fill("Beri");
  await page.getByTestId("search-input").press("Enter");
  await expect(page).toHaveURL(/\/search\?q=Beri$/);
  // The matches of the search before stay until these are there, and look the same.
  await expect(page.getByTestId("search-results")).toHaveAttribute("data-query", "Beri");
  await expect(page.getByTestId("search-results")).toHaveAttribute("data-stale", "false");
  await expect(hits).toHaveCount(3);
  await expect(hits.nth(0).getByTestId("search-match")).toHaveText("Bericht");

  // What nobody wrote is not found.
  await page.getByTestId("search-input").fill("Vertrag");
  await page.getByTestId("search-input").press("Enter");
  await expect(page.getByTestId("search-empty")).toHaveAttribute("data-filtered", "false");
  await expect(hits).toHaveCount(0);

  // A phrase in quotation marks appears in the text exactly like that.
  await page.getByTestId("search-input").fill('"Bericht ist fertig"');
  await page.getByTestId("search-input").press("Enter");
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Der Bericht ist fertig");

  // A search longer than the server accepts does not go out.
  await page.getByTestId("search-input").fill("a".repeat(201));
  await expect(page.getByTestId("search-input-error")).toBeVisible();
  await expect(page.getByTestId("search-submit")).toBeDisabled();
  await expect(page.getByTestId("search-input")).toHaveAttribute("aria-invalid", "true");
});

test("filters narrow the search, and nobody finds what they may not read", async ({ page, newSession, guard }) => {
  const { space, ben, bensPage, main } = await spaceWithTwo(page, newSession);
  const bensId = await ownMemberId(bensPage, space);
  // Only Anna belongs to the channel.
  const project = await createChannel(page, space, "projekt");
  await postMessages(page, main, ["Plan für Montag"]);
  await postMessages(bensPage, main, ["Plan für Dienstag"]);
  await postMessages(page, project, ["Plan für das Projekt"]);
  await expect(messageAt(page, 2)).toBeVisible();
  const sketch = textFile("Plan-Skizze_final.txt", "Ein Entwurf\n");
  await attach(page, [sketch]);
  await expect(pending(page, sketch.name)).toHaveAttribute("data-status", "ready");
  await sendMessage(page, "Anbei");
  await untilFound(page, main.spaceId, "Plan", 4);

  await openView(page, "search");
  const input = page.getByTestId("search-input");
  const hits = page.getByTestId("search-hit");
  const filters = page.getByTestId("search-filters");
  await input.fill("Plan");
  await input.press("Enter");
  // The name of a file counts too, in its parts.
  await expect(hits).toHaveCount(4);
  await expect(filters).toHaveAttribute("data-count", "0");
  await expect(page.getByTestId("search-reset")).toHaveCount(0);

  // A conversation.
  await page.getByTestId("search-conversation").selectOption(project.id);
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Plan für das Projekt");
  await expect(filters).toHaveAttribute("data-count", "1");
  await expect(page).toHaveURL(new RegExp(`[?&]in=${project.id}`));
  await page.getByTestId("search-reset").click();
  await expect(hits).toHaveCount(4);
  await expect(page.getByTestId("search-conversation")).toHaveValue("");

  // Who wrote it. The search field above narrows the choice on the server: the page asks with what was typed.
  const author = page.getByTestId("search-author");
  const authorSearch = page.getByTestId("search-author-search");
  const asked = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return MEMBERS_PATH.test(url.pathname) && url.searchParams.get("query") === ben.name;
  });
  await authorSearch.fill(ben.name);
  await asked;
  await expect(author.getByRole("option")).toHaveCount(2);
  await author.selectOption(bensId);
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Plan für Dienstag");
  // Whoever is selected stays selected, even if the search no longer finds them.
  await authorSearch.fill("niemand, der so heißt");
  await expect(author).toHaveValue(bensId);
  await expect(author.getByRole("option", { name: ben.name })).toHaveCount(1);
  await expect(hits).toHaveCount(1);
  await author.selectOption("");
  await expect(author.getByRole("option")).toHaveCount(1);
  await authorSearch.fill("");
  await expect(hits).toHaveCount(4);
  await expect(filters).toHaveAttribute("data-count", "0");

  // Only what carries a file: the hit here is in the file name, not in the text.
  await page.getByTestId("search-has-file").click();
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("message-body")).toHaveText("Anbei");
  await expect(hits.getByTestId("search-hit-file")).toHaveText(sketch.name);
  await expect(hits.getByTestId("search-match")).toHaveCount(0);

  // The time range: everything lies before a day in the far future, nothing after it.
  await page.getByTestId("search-until").fill("2099-01-01");
  await expect(filters).toHaveAttribute("data-count", "2");
  await expect(hits).toHaveCount(1);
  await page.getByTestId("search-since").fill("2098-12-31");
  await expect(page.getByTestId("search-empty")).toHaveAttribute("data-filtered", "true");
  // The filters are in the address and survive a reload.
  await page.reload();
  await expect(page.getByTestId("search-since")).toHaveValue("2098-12-31");
  await expect(page.getByTestId("search-has-file")).toBeChecked();
  await expect(page.getByTestId("search-empty")).toHaveAttribute("data-filtered", "true");
  await page.getByTestId("search-reset").click();
  await expect(hits).toHaveCount(4);

  // Ben does not belong to the channel: he does not find what is in it, and the channel is not offered as a choice.
  await openView(bensPage, "search");
  await bensPage.getByTestId("search-input").fill("Plan");
  await bensPage.getByTestId("search-input").press("Enter");
  const bensHits = bensPage.getByTestId("search-hit");
  await expect(bensHits).toHaveCount(3);
  await expect(bensHits.getByText("Plan für das Projekt")).toHaveCount(0);
  await expect(bensPage.getByTestId("search-conversation").locator(`option[value="${project.id}"]`)).toHaveCount(0);
  expect(await searchBodies(bensPage, main.spaceId, "Projekt")).toEqual([]);

  // An address that names the channel does not lead into it either: the server refuses, and the view says so.
  guard.allowStatus(403, SEARCH_PATH);
  await bensPage.goto(`${spacePath(space.slug, "search")}?q=Plan&in=${project.id}`);
  await expect(bensPage.getByTestId("search").getByTestId("error-panel")).toHaveAttribute("data-code", "forbidden");
  await expect(bensHits).toHaveCount(0);
  await bensPage.getByTestId("search-reset").click();
  await expect(bensHits).toHaveCount(3);
});

test("the most relevant hits come first on request, and links and replies can be searched alone", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  const thorough = "Umzug: Vor dem Umzug packen wir, nach dem Umzug essen wir";
  const [root] = await postMessages(page, main, [
    thorough,
    "Wer kommt zum Umzug?",
    "Karte zum Umzug: https://example.com/karte",
  ]);
  if (root === undefined) {
    throw new Error("the first message was not sent");
  }
  await postReplies(page, main, root, ["Zum Umzug komme ich", "Weg zum Umzug: https://example.com/weg"]);
  await untilFound(page, main.spaceId, "Umzug", 5);

  await openView(page, "search");
  await page.getByTestId("search-input").fill("Umzug");
  await page.getByTestId("search-input").press("Enter");
  const hits = page.getByTestId("search-hit");
  const bodies = hits.getByTestId("message-body");
  const sort = page.getByTestId("search-sort");
  const filters = page.getByTestId("search-filters");
  await expect(sort).toHaveValue("newest");
  await expect(hits).toHaveCount(5);
  await expect(bodies.last()).toHaveText(thorough);

  // The oldest message says the word three times. The order is in the address; it is not a filter.
  await sort.selectOption("relevance");
  await expect(bodies.first()).toHaveText(thorough);
  await expect(hits).toHaveCount(5);
  await expect(page).toHaveURL(/[?&]sort=relevance(&|$)/);
  await expect(filters).toHaveAttribute("data-count", "0");
  await expect(page.getByTestId("search-truncated")).toHaveCount(0);

  // It survives a reload, and somebody who looks at a hit finds it again on the way back.
  await page.reload();
  await expect(sort).toHaveValue("relevance");
  await expect(bodies.first()).toHaveText(thorough);
  await hits.first().getByTestId("search-hit-link").click();
  await expectConversation(page, main.name);
  await page.goBack();
  await expect(sort).toHaveValue("relevance");
  await expect(hits).toHaveCount(5);
  await expect(bodies.first()).toHaveText(thorough);

  // Both filters with the keyboard, one after the other and together, in this order as well.
  const links = page.getByTestId("search-has-link");
  const threads = page.getByTestId("search-in-threads");
  await links.focus();
  await page.keyboard.press("Space");
  await expect(hits).toHaveCount(2);
  await expect(page).toHaveURL(/[?&]links=true(&|$)/);
  await page.keyboard.press("Tab");
  await expect(threads).toBeFocused();
  await page.keyboard.press("Space");
  await expect(hits).toHaveCount(1);
  await expect(bodies).toContainText("Weg zum Umzug");
  await expect(filters).toHaveAttribute("data-count", "2");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Space");
  await expect(links).not.toBeChecked();
  await expect(hits).toHaveCount(2);
  await expect(hits.getByTestId("search-hit-reply")).toHaveCount(2);

  // Resetting the filters leaves the order; the usual one is not in the address.
  await page.getByTestId("search-reset").click();
  await expect(hits).toHaveCount(5);
  await expect(sort).toHaveValue("relevance");
  await sort.selectOption("newest");
  await expect(bodies.last()).toHaveText(thorough);
  await expect(page).toHaveURL(/\/search\?q=Umzug$/);

  // If there are more hits than the server ranks, the view says so.
  await page.route(
    (url) => SEARCH_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), truncated: true } });
    },
  );
  await page.reload();
  await expect(page.getByTestId("search-truncated")).toContainText("500");
  await expect(page.getByTestId("search-count")).toContainText("5");
});

test("/search and a keyboard shortcut lead into the search", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await postMessages(page, main, ["Der Vertrag liegt bei"]);
  await expect(messageAt(page, 1)).toBeVisible();
  await untilFound(page, main.spaceId, "Vertrag", 1);
  const input = page.getByTestId("composer-input");

  // The command is in the list; when run, it opens the search with what followed it.
  await input.pressSequentially("/sea");
  await expect(suggestion(page, "command:search")).toHaveAttribute("aria-selected", "true");
  await input.press("Tab");
  await expectField(input).toHaveValue("/search ");
  await input.pressSequentially("Vertrag");
  await input.press("Enter");
  await expect(page.getByTestId("search")).toBeVisible();
  await expect(page).toHaveURL(/\/search\?q=Vertrag$/);
  await expect(page.getByTestId("search-input")).toHaveValue("Vertrag");
  const hits = page.getByTestId("search-hit");
  await expect(hits).toHaveCount(1);
  await expect(hits.getByTestId("search-match")).toHaveText("Vertrag");

  // The hit leads to the message in its conversation; the command is no longer in the field there.
  await hits.getByTestId("search-hit-link").click();
  await expectConversation(page, main.name);
  await expect(messageAt(page, 1)).toHaveAttribute("data-highlighted", "true");
  await expectField(input).toHaveValue("");

  // The same command again is a new search: it also finds what was written since.
  await postMessages(page, main, ["Der zweite Vertrag folgt"]);
  await expect(messageAt(page, 2)).toBeVisible();
  await untilFound(page, main.spaceId, "Vertrag", 2);
  await input.fill("/search Vertrag");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=Vertrag$/);
  await expect(hits).toHaveCount(2);
  await hits.first().getByTestId("search-hit-link").click();
  await expectConversation(page, main.name);

  // The shortcut opens an empty search, also from within the composer; the help lists it.
  await input.focus();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.getByTestId("search")).toBeVisible();
  await expect(page.getByTestId("search-input")).toBeFocused();
  await expect(page.getByTestId("search-input")).toHaveValue("");
  await expect(page.getByTestId("search-start")).toBeVisible();

  // In the open search, the shortcut leads into the search field and selects what is there; query and filters stay.
  await page.getByTestId("search-input").fill("Vertrag");
  await page.getByTestId("search-input").press("Enter");
  await page.getByTestId("search-has-file").click();
  await expect(page.getByTestId("search-filters")).toHaveAttribute("data-count", "1");
  await expect(page.getByTestId("search-has-file")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.getByTestId("search-input")).toBeFocused();
  await expect(page.getByTestId("search-input")).toHaveValue("Vertrag");
  await expect
    .poll(() =>
      page
        .getByTestId("search-input")
        .evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]),
    )
    .toEqual([0, "Vertrag".length]);
  await expect(page).toHaveURL(/[?&]q=Vertrag(&|$)/);
  await expect(page.getByTestId("search-has-file")).toBeChecked();
  await expect(page.getByTestId("search-filters")).toHaveAttribute("data-count", "1");

  await page.getByTestId("search-input").blur();
  await page.keyboard.press("ControlOrMeta+/");
  await expect(shortcut(page, "search.open")).toBeVisible();
});

test("a word is also found inside other words, and the view says when it is not", { tag: "@stores" }, async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await openConversation(page, main.name);
  await postMessages(page, main, [
    "Das Board tagt am Montag",
    "Das **Dashboard** ist fertig",
    "Die Rechnungsprüfung dauert noch",
  ]);
  const sheet = textFile("Dashboard_2026.txt", "Zahlen\n");
  await attach(page, [sheet]);
  await expect(pending(page, sheet.name)).toHaveAttribute("data-status", "ready");
  await sendMessage(page, "Anbei");
  await untilFound(page, main.spaceId, "board", 3);

  await openView(page, "search");
  await expect(page.getByTestId("search-hint")).toContainText("„board“ findet „Dashboard“");
  const input = page.getByTestId("search-input");
  const hits = page.getByTestId("search-hit");
  const bodies = hits.getByTestId("message-body");
  await input.fill("board");
  await input.press("Enter");
  await expect(bodies).toHaveText(["Anbei", "Das Dashboard ist fertig", "Das Board tagt am Montag"]);
  // The whole word is highlighted, also inside formatting.
  await expect(hits.nth(1).getByTestId("search-match")).toHaveText("Dashboard");
  await expect(page.getByTestId("search-whole-words")).toHaveCount(0);

  // The most relevant first: a message with the whole word comes before newer ones with a part of one.
  await page.getByTestId("search-sort").selectOption("relevance");
  await expect(bodies).toHaveText(["Das Board tagt am Montag", "Anbei", "Das Dashboard ist fertig"]);

  // Case and umlauts make no difference.
  await input.fill("PRUFUNG");
  await input.press("Enter");
  await expect(bodies).toHaveText(["Die Rechnungsprüfung dauert noch"]);
  await expect(hits.getByTestId("search-match")).toHaveText("Rechnungsprüfung");

  // A minus and a phrase mean whole words.
  await input.fill("dashboard -board");
  await input.press("Enter");
  await expect(bodies).toHaveText(["Anbei", "Das Dashboard ist fertig"]);
  await input.fill('"das board"');
  await input.press("Enter");
  await expect(bodies).toHaveText(["Das Board tagt am Montag"]);

  // While the engine does not answer, the server says so with its hits, and the view tells whoever searches.
  await page.route(
    (url) => SEARCH_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), partsOfWords: false } });
    },
  );
  await page.reload();
  await expect(bodies).toHaveText(["Das Board tagt am Montag"]);
  await expect(page.getByTestId("search-whole-words")).toHaveText("Wortteile werden gerade nicht durchsucht");
});

test("a long list of hits comes in pages", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  // The oldest carries a link: its screen-reader-only hint is positioned absolutely and sits at the end of the list.
  await postMessages(page, main, ["Serie https://example.com/plan", ...numbered(54, "Serie")]);
  await untilFound(page, main.spaceId, "Serie", 55);

  await openView(page, "search");
  await page.getByTestId("search-input").fill("Serie");
  await page.getByTestId("search-input").press("Enter");
  const hits = page.getByTestId("search-hit");
  const list = page.getByTestId("search-results");
  await expect(hits).toHaveCount(50);
  await expect(list).toHaveAttribute("data-complete", "false");
  await expect(hits.first().getByTestId("message-body")).toHaveText("Serie 54");

  await page.getByTestId("search-more").click();
  await expect(hits).toHaveCount(55);
  await expect(list).toHaveAttribute("data-complete", "true");
  await expect(hits.last().getByTestId("message-body")).toContainText("Serie https://example.com/plan");
  await expect(page.getByTestId("search-more")).toHaveCount(0);

  // The list scrolls within its view; the document itself never gets taller than the window.
  await hits.last().scrollIntoViewIfNeeded();
  await expect(hits.last()).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("the search language of the Space determines which word forms belong together", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await postMessages(page, main, ["The companies are late"]);
  await untilFound(page, main.spaceId, "companies", 1);
  // German does not know the stem that English reduces both words to, and neither holds the other.
  expect(await searchBodies(page, main.spaceId, "company")).toEqual([]);

  await openView(page, "settings");
  const language = page.getByTestId("setting-searchLanguage");
  await expect(language).toHaveValue("de");
  await language.selectOption("en");
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("settings-save").click();
  expect((await sent).postDataJSON()).toEqual({ settings: { searchLanguage: "en" } });
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // Afterwards the search also finds what was there before.
  await expect.poll(() => searchBodies(page, main.spaceId, "company")).toEqual(["The companies are late"]);
  await openView(page, "search");
  await page.getByTestId("search-input").fill("company");
  await page.getByTestId("search-input").press("Enter");
  await expect(page.getByTestId("search-hit")).toHaveCount(1);
  await expect(page.getByTestId("search-hit").getByTestId("search-match")).toHaveText("companies");
});

test("the same search submitted again also finds what was written since", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const main = await mainChannel(page, space);
  await postMessages(page, main, ["Termin am Montag"]);
  await untilFound(page, main.spaceId, "Termin", 1);

  await openView(page, "search");
  const input = page.getByTestId("search-input");
  const hits = page.getByTestId("search-hit");
  await input.fill("Termin");
  await input.press("Enter");
  await expect(hits).toHaveCount(1);

  // The hits stay as they were at search time; the next search asks again, even if it is the same.
  await postMessages(page, main, ["Termin verschoben"]);
  await untilFound(page, main.spaceId, "Termin", 2);
  await expect(page.getByTestId("search-results")).toHaveAttribute("data-stale", "false");
  await expect(hits).toHaveCount(1);
  const searched = page.waitForRequest((request) => SEARCH_PATH.test(new URL(request.url()).pathname));
  await input.press("Enter");
  await searched;
  await expect(hits).toHaveCount(2);
  await expect(hits.first().getByTestId("message-body")).toHaveText("Termin verschoben");
  await expect(page).toHaveURL(/\/search\?q=Termin$/);
});

test("a day can be typed digit by digit into the date field", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "search");
  const since = page.getByTestId("search-since");

  // January 1 is the same day in every order of the fields; which order the browser shows does not depend on the
  // page's language. On the way to 2026 the field reports the years 2, 20 and 202: none of them clears it.
  await since.pressSequentially("01012026");
  await expect(since).toHaveValue("2026-01-01");
  await expect(page).toHaveURL(/[?&]since=2026-01-01(&|$)/);
  await expect(page.getByTestId("search-filters")).toHaveAttribute("data-count", "1");

  // A half-typed day does not narrow anything; whoever leaves the field sees the day being searched for again.
  const until = page.getByTestId("search-until");
  // Seven digits: in every order the year stays 202.
  await until.pressSequentially("0101202");
  await until.blur();
  await expect(until).toHaveValue("");
  await expect(page.getByTestId("search-filters")).toHaveAttribute("data-count", "1");
  await expect(since).toHaveValue("2026-01-01");
});

test('if the members cannot be loaded, the "Written by" filter says so and reloads on request', async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  let failing = true;
  await page.route(
    (url) => MEMBERS_PATH.test(url.pathname),
    async (route) => {
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      await route.fallback();
    },
  );
  guard.allowStatus(500, MEMBERS_PATH);
  // Freshly loaded, the page does not know the members yet: the search asks for them itself.
  await page.goto(spacePath(space.slug, "search"));
  const author = page.getByTestId("search-author");
  const failure = page.getByTestId("search-authors-error");
  await expect(failure).toBeVisible({ timeout: 20_000 });
  await expect(failure).toContainText("e2e-internal");
  await expect(author.getByRole("option")).toHaveCount(1);

  failing = false;
  await page.getByTestId("search-authors-retry").click();
  await expect(author.getByRole("option", { name: person.name })).toHaveCount(1);
  await expect(failure).toHaveCount(0);
  // Its button went with the message: focus is on the filter it was about.
  await expect(author).toBeFocused();
});

test('if the member that "Written by" names cannot be loaded, the filter says so and reloads on request', async ({
  page,
  guard,
}) => {
  const person = newPerson();
  await signUp(page, person);
  const space = await createSpace(page);
  const ownId = await ownMemberId(page, space);
  let failing = true;
  await page.route(
    (url) => MEMBER_PATH.test(url.pathname),
    async (route) => {
      if (failing) {
        await route.fulfill(apiError(500, "internal"));
        return;
      }
      await route.fallback();
    },
  );
  guard.allowStatus(500, MEMBER_PATH);
  await page.goto(`${spacePath(space.slug, "search")}?by=${ownId}`);
  const author = page.getByTestId("search-author");
  await expect(author).toHaveValue(ownId);
  // If the search above the choice does not find the selected member, the filter fetches that member individually,
  // and that fails.
  await page.getByTestId("search-author-search").fill("niemand, der so heißt");
  const failure = page.getByTestId("search-authors-error");
  await expect(failure).toBeVisible({ timeout: 20_000 });
  await expect(failure).toContainText("e2e-internal");
  await expect(author).toHaveValue(ownId);

  failing = false;
  await page.getByTestId("search-authors-retry").click();
  await expect(author.getByRole("option", { name: person.name })).toHaveCount(1);
  await expect(failure).toHaveCount(0);
  await expect(author).toBeFocused();
});
