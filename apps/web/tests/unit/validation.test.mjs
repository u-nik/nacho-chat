import assert from "node:assert/strict";
import test from "node:test";
import { EMAIL_MAX_LENGTH, ICON_MAX_LENGTH, NAME_MAX_LENGTH } from "../../src/constants/limits.ts";
import { FIELD_ERROR_CODES } from "../../src/lib/api/errors.ts";
import { displayNameProblem, emailProblem, iconProblem, nameProblem } from "../../src/lib/validation.ts";

test("ein Name darf nicht fehlen und nicht länger sein als erlaubt", () => {
  assert.equal(nameProblem(""), "required");
  assert.equal(nameProblem("Ada"), null);
  assert.equal(nameProblem("a".repeat(NAME_MAX_LENGTH)), null);
  assert.equal(nameProblem("a".repeat(NAME_MAX_LENGTH + 1)), "too_long");
});

test("ein leerer Anzeigename ist erlaubt, ein zu langer nicht", () => {
  assert.equal(displayNameProblem(""), null);
  assert.equal(displayNameProblem("a".repeat(NAME_MAX_LENGTH)), null);
  assert.equal(displayNameProblem("a".repeat(NAME_MAX_LENGTH + 1)), "too_long");
});

test("ein Icon ist leer oder genau ein Emoji", () => {
  assert.equal(iconProblem(""), null);
  assert.equal(iconProblem("🚀"), null);
  assert.equal(iconProblem("👩‍💻"), null);
  assert.equal(iconProblem("🚀🚀"), "invalid");
  assert.equal(iconProblem("TR"), "invalid");
  assert.ok("👨‍👩‍👧‍👦".length <= ICON_MAX_LENGTH, "ein zusammengesetztes Emoji passt in die Grenze des Vertrags");
});

test("eine E-Mail-Adresse muss da sein und wie eine aussehen", () => {
  assert.equal(emailProblem(""), "required");
  assert.equal(emailProblem("ada@example.com"), null);
  for (const email of ["ada", "ada@", "@example.com", "ada@example", "ada example@example.com", "a@b@c.de"]) {
    assert.equal(emailProblem(email), "invalid", email);
  }
  assert.equal(emailProblem(`${"a".repeat(EMAIL_MAX_LENGTH)}@example.com`), "invalid");
});

test("jedes Ergebnis ist ein Code, für den es einen Text am Feld gibt", () => {
  const results = [nameProblem(""), nameProblem("a".repeat(999)), displayNameProblem("a".repeat(999))];
  results.push(iconProblem("xx"), emailProblem(""), emailProblem("x"));
  for (const code of results) {
    assert.ok(FIELD_ERROR_CODES.includes(code), String(code));
  }
});
