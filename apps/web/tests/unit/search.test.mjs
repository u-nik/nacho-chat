import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  dayStart,
  filterCount,
  isEnteredDay,
  matchPattern,
  missesParts,
  queryProblem,
  searchAddress,
  searchHits,
  searchRequest,
  splitMatches,
} from "../../src/lib/search.ts";

const GENERAL = "0198c0de-0000-7000-8000-000000000001";
const ADA = "0198c0de-0000-7000-8000-000000000002";

test("a day starts at midnight in the person's calendar", () => {
  assert.equal(dayStart("2026-12-05")?.getTime(), new Date(2026, 11, 5).getTime());
  assert.equal(dayStart("2026-12-31", 1)?.getTime(), new Date(2027, 0, 1).getTime());
  assert.equal(dayStart("2024-02-29")?.getTime(), new Date(2024, 1, 29).getTime());
});

test("a day that does not exist is none", () => {
  for (const day of ["", "2026-02-31", "2026-13-01", "2026-00-10", "0050-01-01", "05.12.2026", "2026-12-5", "heute"]) {
    assert.equal(dayStart(day), null, day);
  }
});

test("while someone types the year digit by digit, the day does not go into the search", () => {
  // This is how Chrome reports the field on the way to 2026 when day and month are already set.
  for (const typing of ["0002-01-15", "0020-01-15", "0202-01-15"]) {
    assert.equal(isEnteredDay(typing), false, typing);
    assert.equal(dayStart(typing), null, typing);
    assert.deepEqual(searchAddress({ since: typing }), {}, typing);
  }
  assert.equal(isEnteredDay("2026-01-15"), true);
  assert.equal(isEnteredDay("1999-12-31"), true);
  // An empty field removes the bound; a day that does not exist stays in the field.
  assert.equal(isEnteredDay(""), true);
  assert.equal(isEnteredDay("2026-02-31"), false);
});

test("a search may be as long as the server accepts, without the whitespace at the edges", () => {
  const longest = "a".repeat(LIMITS.searchQueryLength);
  assert.equal(queryProblem(""), null);
  assert.equal(queryProblem(longest), null);
  assert.equal(queryProblem(`  ${longest}  `), null);
  assert.equal(queryProblem(`${longest}a`), "too_long");
  // The server counts characters, not UTF-16 units.
  assert.equal(queryProblem("🌮".repeat(LIMITS.searchQueryLength)), null);
});

test("without text there is nothing to ask", () => {
  assert.equal(searchRequest({}), null);
  assert.equal(searchRequest({ q: "   " }), null);
  assert.equal(searchRequest({ in: GENERAL, files: true }), null);
  assert.equal(searchRequest({ q: "a".repeat(LIMITS.searchQueryLength + 1) }), null);
});

test("the request names what the URL narrows down, and only that", () => {
  assert.deepEqual(searchRequest({ q: "  der Plan " }), { query: "der Plan" });
  assert.deepEqual(searchRequest({ q: "Plan", in: GENERAL, by: ADA, files: true }), {
    query: "Plan",
    conversationId: GENERAL,
    authorId: ADA,
    hasFile: true,
  });
  assert.deepEqual(searchRequest({ q: "Plan", links: true }), { query: "Plan", hasLink: true });
  assert.deepEqual(searchRequest({ q: "Plan", threads: true }), { query: "Plan", inThreads: true });
});

test("the order is in the URL and in the request only if it is not the usual one", () => {
  assert.deepEqual(searchAddress({ q: "Plan", sort: "newest" }), { q: "Plan" });
  assert.deepEqual(searchAddress({ q: "Plan", sort: "relevance" }), { q: "Plan", sort: "relevance" });
  assert.deepEqual(searchRequest({ q: "Plan" }), { query: "Plan" });
  assert.deepEqual(searchRequest({ q: "Plan", files: true, sort: "relevance" }), {
    query: "Plan",
    hasFile: true,
    sort: "relevance",
  });
});

test("both the from and the until day are included", () => {
  assert.deepEqual(searchRequest({ q: "Plan", since: "2026-12-01", until: "2026-12-05" }), {
    query: "Plan",
    since: new Date(2026, 11, 1).toISOString(),
    // The server treats "until" as exclusive: the bound is the start of the following day.
    until: new Date(2026, 11, 6).toISOString(),
  });
  assert.deepEqual(searchRequest({ q: "Plan", since: "2026-12-05", until: "2026-12-05" }), {
    query: "Plan",
    since: new Date(2026, 11, 5).toISOString(),
    until: new Date(2026, 11, 6).toISOString(),
  });
});

test("a day that does not exist does not narrow down", () => {
  assert.deepEqual(searchRequest({ q: "Plan", since: "2026-02-31", until: "morgen" }), { query: "Plan" });
});

test("the URL contains only what means something", () => {
  assert.deepEqual(searchAddress({ q: "  Plan ", in: "", by: "", since: "", until: "", files: false }), { q: "Plan" });
  assert.deepEqual(searchAddress({ q: "Plan", links: false, threads: false }), { q: "Plan" });
  assert.deepEqual(searchAddress({ q: "Plan", links: true, threads: true }), { q: "Plan", links: true, threads: true });
  assert.deepEqual(searchAddress({ q: "", in: GENERAL }), { in: GENERAL });
  assert.deepEqual(searchAddress({ q: "Plan", since: "2026-02-31", until: "2026-12-05", files: true }), {
    q: "Plan",
    until: "2026-12-05",
    files: true,
  });
  assert.deepEqual(searchAddress({}), {});
});

test("the filters are counted, not the search text", () => {
  assert.equal(filterCount({ q: "Plan" }), 0);
  assert.equal(filterCount({}), 0);
  assert.equal(filterCount({ q: "Plan", in: GENERAL, files: true }), 2);
  assert.equal(filterCount({ in: GENERAL, by: ADA, since: "2026-12-01", until: "2026-12-05", files: true }), 5);
  assert.equal(filterCount({ q: "Plan", since: "kein Tag" }), 0);
  assert.equal(filterCount({ q: "Plan", files: true, links: true, threads: true }), 3);
});

test("the order is not a filter: it leaves nothing out", () => {
  assert.equal(filterCount({ q: "Plan", sort: "relevance" }), 0);
  assert.equal(filterCount({ q: "Plan", links: true, sort: "relevance" }), 1);
});

const marked = (text, words) => {
  const pattern = matchPattern(words);
  return pattern === null ? null : splitMatches(text, pattern);
};

test("without words there is nothing to highlight", () => {
  assert.equal(matchPattern([]), null);
  assert.equal(matchPattern(["", ""]), null);
});

test("whole words are highlighted, regardless of case", () => {
  assert.deepEqual(marked("Der Bericht und die Berichte, BERICHT!", ["Bericht"]), [
    { text: "Der ", match: false },
    { text: "Bericht", match: true },
    { text: " und die Berichte, ", match: false },
    { text: "BERICHT", match: true },
    { text: "!", match: false },
  ]);
  // A word inside a longer one is not a match, not even next to umlauts or digits.
  assert.deepEqual(marked("Übersicht, Sicht2 und sicht", ["sicht"]), [
    { text: "Übersicht, Sicht2 und ", match: false },
    { text: "sicht", match: true },
  ]);
});

test("of two words that start at the same place, the longer one wins", () => {
  assert.deepEqual(marked("plan-b und plan", ["plan", "plan-b"]), [
    { text: "plan-b", match: true },
    { text: " und ", match: false },
    { text: "plan", match: true },
  ]);
});

test("a word with pattern characters stands for itself", () => {
  assert.deepEqual(marked("c++ (v1.2) kostet $5 [sic]", ["c++", "v1.2", "$5", "[sic]"]), [
    { text: "c++", match: true },
    { text: " (", match: false },
    { text: "v1.2", match: true },
    { text: ") kostet ", match: false },
    { text: "$5", match: true },
    { text: " ", match: false },
    { text: "[sic]", match: true },
  ]);
  assert.deepEqual(marked("v1x2", ["v1.2"]), [{ text: "v1x2", match: false }]);
});

test("a text without matches stays one piece, an empty one none", () => {
  assert.deepEqual(marked("nichts davon", ["Bericht"]), [{ text: "nichts davon", match: false }]);
  assert.deepEqual(marked("", ["Bericht"]), []);
});

test("the pattern can be reused for every text", () => {
  const pattern = matchPattern(["Plan"]);
  assert.equal(splitMatches("Plan A", pattern).filter((part) => part.match).length, 1);
  assert.equal(splitMatches("Plan B", pattern).filter((part) => part.match).length, 1);
});

test("a match that comes again on a later page stays where it was", () => {
  const page = (...hits) => ({
    items: hits.map(([id, body]) => ({ matches: [], message: { id, body } })),
    nextCursor: null,
  });
  const pages = [page(["1", "as loaded"], ["2", "b"]), page(["3", "c"], ["1", "edited since"])];
  assert.deepEqual(
    searchHits(pages).map(({ message }) => message.body),
    ["as loaded", "b", "c"],
  );
  assert.deepEqual(searchHits([]), []);
});

test("a search misses parts of words only where the installation would find them", () => {
  const whole = { partsOfWords: false };
  const parts = { partsOfWords: true };
  assert.equal(missesParts([whole], true), true);
  // PostgreSQL went on with a list the search engine began.
  assert.equal(missesParts([parts, whole], true), true);
  assert.equal(missesParts([parts], true), false);
  assert.equal(missesParts([whole], false), false);
  assert.equal(missesParts([], true), false);
  // A pod of the previous release says nothing about it.
  assert.equal(missesParts([{}], true), false);
});
