import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  dayStart,
  filterCount,
  isEnteredDay,
  matchPattern,
  queryProblem,
  searchAddress,
  searchRequest,
  splitMatches,
} from "../../src/lib/search.ts";

const GENERAL = "0198c0de-0000-7000-8000-000000000001";
const ADA = "0198c0de-0000-7000-8000-000000000002";

test("ein Tag beginnt um Mitternacht im Kalender der Person", () => {
  assert.equal(dayStart("2026-12-05")?.getTime(), new Date(2026, 11, 5).getTime());
  assert.equal(dayStart("2026-12-31", 1)?.getTime(), new Date(2027, 0, 1).getTime());
  assert.equal(dayStart("2024-02-29")?.getTime(), new Date(2024, 1, 29).getTime());
});

test("ein Tag, den es nicht gibt, ist keiner", () => {
  for (const day of ["", "2026-02-31", "2026-13-01", "2026-00-10", "0050-01-01", "05.12.2026", "2026-12-5", "heute"]) {
    assert.equal(dayStart(day), null, day);
  }
});

test("solange jemand das Jahr Ziffer für Ziffer tippt, geht der Tag nicht in die Suche", () => {
  // So meldet Chrome das Feld auf dem Weg zu 2026, wenn Tag und Monat schon stehen.
  for (const typing of ["0002-01-15", "0020-01-15", "0202-01-15"]) {
    assert.equal(isEnteredDay(typing), false, typing);
    assert.equal(dayStart(typing), null, typing);
    assert.deepEqual(searchAddress({ since: typing }), {}, typing);
  }
  assert.equal(isEnteredDay("2026-01-15"), true);
  assert.equal(isEnteredDay("1999-12-31"), true);
  // Ein leeres Feld hebt die Grenze auf; ein Tag, den es nicht gibt, bleibt im Feld stehen.
  assert.equal(isEnteredDay(""), true);
  assert.equal(isEnteredDay("2026-02-31"), false);
});

test("eine Suche ist so lang, wie der Server sie nimmt, ohne den Leerraum am Rand", () => {
  const longest = "a".repeat(LIMITS.searchQueryLength);
  assert.equal(queryProblem(""), null);
  assert.equal(queryProblem(longest), null);
  assert.equal(queryProblem(`  ${longest}  `), null);
  assert.equal(queryProblem(`${longest}a`), "too_long");
  // Der Server zählt Zeichen, nicht UTF-16-Einheiten.
  assert.equal(queryProblem("🌮".repeat(LIMITS.searchQueryLength)), null);
});

test("ohne Text gibt es nichts zu fragen", () => {
  assert.equal(searchRequest({}), null);
  assert.equal(searchRequest({ q: "   " }), null);
  assert.equal(searchRequest({ in: GENERAL, files: true }), null);
  assert.equal(searchRequest({ q: "a".repeat(LIMITS.searchQueryLength + 1) }), null);
});

test("die Anfrage nennt, was die Adresse einengt, und nur das", () => {
  assert.deepEqual(searchRequest({ q: "  der Plan " }), { query: "der Plan" });
  assert.deepEqual(searchRequest({ q: "Plan", in: GENERAL, by: ADA, files: true }), {
    query: "Plan",
    conversationId: GENERAL,
    authorId: ADA,
    hasFile: true,
  });
});

test("„von“ und „bis“ schließen beide Tage ein", () => {
  assert.deepEqual(searchRequest({ q: "Plan", since: "2026-12-01", until: "2026-12-05" }), {
    query: "Plan",
    since: new Date(2026, 11, 1).toISOString(),
    // Der Server nimmt „bis“ ausschließlich: Die Grenze ist der Beginn des Folgetags.
    until: new Date(2026, 11, 6).toISOString(),
  });
  assert.deepEqual(searchRequest({ q: "Plan", since: "2026-12-05", until: "2026-12-05" }), {
    query: "Plan",
    since: new Date(2026, 11, 5).toISOString(),
    until: new Date(2026, 11, 6).toISOString(),
  });
});

test("ein Tag, den es nicht gibt, engt nicht ein", () => {
  assert.deepEqual(searchRequest({ q: "Plan", since: "2026-02-31", until: "morgen" }), { query: "Plan" });
});

test("in der Adresse steht nur, was etwas sagt", () => {
  assert.deepEqual(searchAddress({ q: "  Plan ", in: "", by: "", since: "", until: "", files: false }), { q: "Plan" });
  assert.deepEqual(searchAddress({ q: "", in: GENERAL }), { in: GENERAL });
  assert.deepEqual(searchAddress({ q: "Plan", since: "2026-02-31", until: "2026-12-05", files: true }), {
    q: "Plan",
    until: "2026-12-05",
    files: true,
  });
  assert.deepEqual(searchAddress({}), {});
});

test("gezählt werden die Filter, nicht der Suchtext", () => {
  assert.equal(filterCount({ q: "Plan" }), 0);
  assert.equal(filterCount({}), 0);
  assert.equal(filterCount({ q: "Plan", in: GENERAL, files: true }), 2);
  assert.equal(filterCount({ in: GENERAL, by: ADA, since: "2026-12-01", until: "2026-12-05", files: true }), 5);
  assert.equal(filterCount({ q: "Plan", since: "kein Tag" }), 0);
});

const marked = (text, words) => {
  const pattern = matchPattern(words);
  return pattern === null ? null : splitMatches(text, pattern);
};

test("ohne Wörter gibt es nichts hervorzuheben", () => {
  assert.equal(matchPattern([]), null);
  assert.equal(matchPattern(["", ""]), null);
});

test("hervorgehoben werden ganze Wörter, gleich wie sie geschrieben sind", () => {
  assert.deepEqual(marked("Der Bericht und die Berichte, BERICHT!", ["Bericht"]), [
    { text: "Der ", match: false },
    { text: "Bericht", match: true },
    { text: " und die Berichte, ", match: false },
    { text: "BERICHT", match: true },
    { text: "!", match: false },
  ]);
  // Ein Wort in einem längeren ist kein Treffer, auch nicht neben Umlauten oder Ziffern.
  assert.deepEqual(marked("Übersicht, Sicht2 und sicht", ["sicht"]), [
    { text: "Übersicht, Sicht2 und ", match: false },
    { text: "sicht", match: true },
  ]);
});

test("von zwei Wörtern, die am selben Ort beginnen, gewinnt das längere", () => {
  assert.deepEqual(marked("plan-b und plan", ["plan", "plan-b"]), [
    { text: "plan-b", match: true },
    { text: " und ", match: false },
    { text: "plan", match: true },
  ]);
});

test("ein Wort mit Zeichen eines Musters steht für sich selbst", () => {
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

test("ein Text ohne Treffer bleibt ein Stück, ein leerer keines", () => {
  assert.deepEqual(marked("nichts davon", ["Bericht"]), [{ text: "nichts davon", match: false }]);
  assert.deepEqual(marked("", ["Bericht"]), []);
});

test("das Muster lässt sich für jeden Text neu verwenden", () => {
  const pattern = matchPattern(["Plan"]);
  assert.equal(splitMatches("Plan A", pattern).filter((part) => part.match).length, 1);
  assert.equal(splitMatches("Plan B", pattern).filter((part) => part.match).length, 1);
});
