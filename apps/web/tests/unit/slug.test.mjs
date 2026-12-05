import assert from "node:assert/strict";
import test from "node:test";
import { SLUG_MAX_LENGTH } from "../../src/constants/limits.ts";
import { slugFromName, slugProblem } from "../../src/lib/slug.ts";

test("aus einem Namen wird ein Vorschlag aus Kleinbuchstaben, Ziffern und Bindestrichen", () => {
  assert.equal(slugFromName("Team Rocket 2"), "team-rocket-2");
  assert.equal(slugFromName("  Hallo,   Welt!  "), "hallo-welt");
});

test("Umlaute werden ausgeschrieben, Akzente fallen weg", () => {
  assert.equal(slugFromName("Größe & Überfluss"), "groesse-ueberfluss");
  assert.equal(slugFromName("Café Olé"), "cafe-ole");
  assert.equal(slugFromName("ÄÖÜ"), "aeoeue");
});

test("ein Name ohne verwertbare Zeichen ergibt keinen Vorschlag", () => {
  assert.equal(slugFromName("🎉 !!!"), "");
  assert.equal(slugFromName("日本語"), "");
});

test("der Vorschlag ist nie länger als erlaubt und endet nicht auf einem Bindestrich", () => {
  const long = slugFromName(`${"a".repeat(SLUG_MAX_LENGTH - 1)} b c`);
  assert.equal(long, "a".repeat(SLUG_MAX_LENGTH - 1));
  assert.equal(slugProblem(long), null);
});

test("jeder Vorschlag besteht die eigene Prüfung oder ist zu kurz", () => {
  for (const name of ["Nacho", "a", "Ärzte ohne Grenzen", "x--y", "-rand-", "R2-D2"]) {
    const slug = slugFromName(name);
    assert.ok([null, "too_short", "required"].includes(slugProblem(slug)), `${name} → ${slug}`);
  }
});

test("die Prüfung nennt, was am Kurznamen nicht stimmt", () => {
  assert.equal(slugProblem(""), "required");
  assert.equal(slugProblem("a"), "too_short");
  assert.equal(slugProblem("a".repeat(SLUG_MAX_LENGTH + 1)), "too_long");
  assert.equal(slugProblem("ab"), null);
  assert.equal(slugProblem("a".repeat(SLUG_MAX_LENGTH)), null);
  for (const slug of ["Team", "team rocket", "-team", "team-", "tëam", "team_1", "a.b"]) {
    assert.equal(slugProblem(slug), "invalid", slug);
  }
});
