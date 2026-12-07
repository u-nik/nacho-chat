import assert from "node:assert/strict";
import test from "node:test";
import { SLUG_MAX_LENGTH } from "../../src/constants/limits.ts";
import { slugFromName, slugProblem } from "../../src/lib/slug.ts";

test("a name becomes a suggestion of lowercase letters, digits and hyphens", () => {
  assert.equal(slugFromName("Team Rocket 2"), "team-rocket-2");
  assert.equal(slugFromName("  Hallo,   Welt!  "), "hallo-welt");
});

test("umlauts are spelled out, accents are dropped", () => {
  assert.equal(slugFromName("Größe & Überfluss"), "groesse-ueberfluss");
  assert.equal(slugFromName("Café Olé"), "cafe-ole");
  assert.equal(slugFromName("ÄÖÜ"), "aeoeue");
});

test("a name without usable characters yields no suggestion", () => {
  assert.equal(slugFromName("🎉 !!!"), "");
  assert.equal(slugFromName("日本語"), "");
});

test("the suggestion is never longer than allowed and does not end with a hyphen", () => {
  const long = slugFromName(`${"a".repeat(SLUG_MAX_LENGTH - 1)} b c`);
  assert.equal(long, "a".repeat(SLUG_MAX_LENGTH - 1));
  assert.equal(slugProblem(long), null);
});

test("every suggestion passes the own check or is too short", () => {
  for (const name of ["Nacho", "a", "Ärzte ohne Grenzen", "x--y", "-rand-", "R2-D2"]) {
    const slug = slugFromName(name);
    assert.ok([null, "too_short", "required"].includes(slugProblem(slug)), `${name} → ${slug}`);
  }
});

test("the check names what is wrong with the slug", () => {
  assert.equal(slugProblem(""), "required");
  assert.equal(slugProblem("a"), "too_short");
  assert.equal(slugProblem("a".repeat(SLUG_MAX_LENGTH + 1)), "too_long");
  assert.equal(slugProblem("ab"), null);
  assert.equal(slugProblem("a".repeat(SLUG_MAX_LENGTH)), null);
  for (const slug of ["Team", "team rocket", "-team", "team-", "tëam", "team_1", "a.b"]) {
    assert.equal(slugProblem(slug), "invalid", slug);
  }
});
