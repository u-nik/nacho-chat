import assert from "node:assert/strict";
import test from "node:test";
import { formatDate } from "../../src/lib/format.ts";
import { memberLabel } from "../../src/lib/members.ts";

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
