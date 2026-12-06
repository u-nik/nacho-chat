import assert from "node:assert/strict";
import test from "node:test";
import { formatDate, formatDateTime, formatDay, formatRecent, formatTime } from "../../src/lib/format.ts";
import { memberLabel, nameQuery } from "../../src/lib/members.ts";

test("ein Datum erscheint in der Sprache der Oberfläche", () => {
  // Mittag in UTC ist in jeder Zeitzone, in der die Tests laufen, derselbe Kalendertag.
  assert.equal(formatDate("de", "2030-03-05T12:00:00Z"), "5. März 2030");
  assert.equal(formatDate("en", "2030-03-05T12:00:00Z"), "March 5, 2030");
});

test("ein unlesbarer Wert bleibt sichtbar", () => {
  assert.equal(formatDate("de", "bald"), "bald");
});

test("ein Mitglied ohne Namen bekommt den Ersatztext", () => {
  assert.equal(memberLabel({ name: "Ada" }, "Gelöschter Account"), "Ada");
  assert.equal(memberLabel({ name: "" }, "Gelöschter Account"), "Gelöschter Account");
});

test("die Uhrzeit einer Nachricht steht kurz da, der volle Zeitpunkt ausgeschrieben", () => {
  // Die Stunde hängt an der Zeitzone des Rechners, die Form an der Sprache.
  const local = new Date(2030, 2, 5, 14, 7, 9).toISOString();
  assert.equal(formatTime("de", local), "14:07");
  assert.match(formatTime("en", local), /^2:07\sPM$/);
  assert.match(formatDateTime("de", local), /^Dienstag, 5\. März 2030\D+14:07:09$/);
  assert.match(formatDateTime("en", local), /^Tuesday, March 5, 2030\D+2:07:09\sPM$/);
  assert.equal(formatTime("de", "gleich"), "gleich");
  assert.equal(formatDateTime("de", "gleich"), "gleich");
});

test("der Tag über den Nachrichten heißt heute und gestern beim Namen", () => {
  const now = new Date(2030, 2, 5, 9, 0);
  assert.equal(formatDay("de", new Date(2030, 2, 5, 0, 1).toISOString(), now), "Heute");
  assert.equal(formatDay("de", new Date(2030, 2, 4, 23, 59).toISOString(), now), "Gestern");
  assert.equal(formatDay("en", new Date(2030, 2, 5, 8, 0).toISOString(), now), "Today");
  assert.equal(formatDay("en", new Date(2030, 2, 4, 8, 0).toISOString(), now), "Yesterday");
});

test("ältere Tage tragen Wochentag und Datum, das Jahr nur, wenn es ein anderes ist", () => {
  const now = new Date(2030, 2, 5, 9, 0);
  assert.equal(formatDay("de", new Date(2030, 2, 3, 12, 0).toISOString(), now), "Sonntag, 3. März");
  assert.equal(formatDay("en", new Date(2030, 2, 3, 12, 0).toISOString(), now), "Sunday, March 3");
  assert.equal(formatDay("de", new Date(2029, 11, 31, 12, 0).toISOString(), now), "Montag, 31. Dezember 2029");
  assert.equal(formatDay("de", "neulich", now), "neulich");
});

test("der Tag stimmt auch über eine Zeitumstellung hinweg", () => {
  // Zwischen beiden Mitternächten liegen je nach Zeitzone 23, 24 oder 25 Stunden; es bleibt ein Tag.
  const now = new Date(2030, 2, 31, 12, 0);
  assert.equal(formatDay("de", new Date(2030, 2, 30, 12, 0).toISOString(), now), "Gestern");
  assert.equal(formatDay("de", new Date(2030, 9, 26, 12, 0).toISOString(), new Date(2030, 9, 27, 12, 0)), "Gestern");
});

test("was heute geschah, nennt nur die Uhrzeit, Älteres auch den Tag", () => {
  const now = new Date(2030, 2, 5, 18, 0);
  const today = new Date(2030, 2, 5, 9, 30).toISOString();
  const earlier = new Date(2030, 1, 20, 9, 30).toISOString();
  const lastYear = new Date(2029, 10, 3, 9, 30).toISOString();
  assert.equal(formatRecent("de", today, now), formatTime("de", today));
  assert.equal(formatRecent("de", earlier, now), `20. Feb., ${formatTime("de", earlier)}`);
  assert.equal(formatRecent("en", earlier, now), `Feb 20, ${formatTime("en", earlier)}`);
  // Das Jahr steht nur dabei, wenn es nicht das laufende ist.
  assert.equal(formatRecent("de", lastYear, now), `3. Nov. 2029, ${formatTime("de", lastYear)}`);
  assert.equal(formatRecent("de", "bald", now), "bald");
});

test("eine Suche nach Mitgliedern fragt höchstens so viele Zeichen, wie ein Name haben kann", () => {
  assert.equal(nameQuery("  Ben "), "Ben");
  assert.equal(nameQuery("a".repeat(200)), "a".repeat(80));
  // Gezählt wird in Zeichen wie am Server, nicht in Einheiten von UTF-16.
  assert.equal(nameQuery("🌮".repeat(100)), "🌮".repeat(80));
});
