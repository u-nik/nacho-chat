import assert from "node:assert/strict";
import test from "node:test";
import {
  EMAIL_MAX_LENGTH,
  ICON_INPUT_MAX_LENGTH,
  ICON_MAX_LENGTH,
  NAME_INPUT_MAX_LENGTH,
  NAME_MAX_LENGTH,
} from "../../src/constants/limits.ts";
import { FIELD_ERROR_CODES } from "../../src/lib/api/errors.ts";
import { trimSpace } from "../../src/lib/text.ts";
import { displayNameProblem, emailProblem, iconProblem, nameProblem } from "../../src/lib/validation.ts";

test("a name must not be missing or longer than allowed", () => {
  assert.equal(nameProblem(""), "required");
  assert.equal(nameProblem("Ada"), null);
  assert.equal(nameProblem("a".repeat(NAME_MAX_LENGTH)), null);
  assert.equal(nameProblem("a".repeat(NAME_MAX_LENGTH + 1)), "too_long");
});

test("the length of a name counts characters like the server, not the units of the input field", () => {
  const longest = "🌮".repeat(NAME_MAX_LENGTH);
  assert.equal(longest.length, NAME_MAX_LENGTH * 2);
  assert.equal(nameProblem(longest), null);
  assert.equal(displayNameProblem(longest), null);
  assert.equal(nameProblem(`${longest}🌮`), "too_long");
  assert.equal(displayNameProblem(`${longest}a`), "too_long");
  assert.ok(longest.length <= NAME_INPUT_MAX_LENGTH, "the longest name fits into the field");
});

test("an empty display name is allowed, a too long one is not", () => {
  assert.equal(displayNameProblem(""), null);
  assert.equal(displayNameProblem("a".repeat(NAME_MAX_LENGTH)), null);
  assert.equal(displayNameProblem("a".repeat(NAME_MAX_LENGTH + 1)), "too_long");
});

// The same cases as the server's test (`validate_test.go`); there as here `trimSpace` removes whitespace at the edges.
test("an icon is empty or one emoji, as the server checks it", () => {
  const valid = [
    "",
    "🌮",
    "🚀",
    "👩‍💻",
    "👩🏽‍🚀",
    "👍🏽",
    "🇩🇪",
    "🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
    "❤️",
    "🏴",
    "🏴\u{e0075}\u{e0073}\u{e0063}\u{e0061}\u{e007f}",
    // One emoji made of several pictographs: the joiner combines them into one.
    "👨‍👩‍👧‍👦",
    "🧑🏻‍❤️‍💋‍🧑🏽",
    "🏳️‍🌈",
    "🏳️‍⚧️",
    "🏴‍☠️",
    "🕵🏽‍♂️",
    "1️⃣",
    "#⃣",
    "*️⃣",
    "‼️",
    "ℹ️",
    "↔️",
    "◾",
    "〰",
  ];
  for (const icon of valid) {
    assert.equal(iconProblem(icon), null, JSON.stringify(icon));
  }
  const invalid = [
    "A",
    "Acme",
    "🌮 Acme",
    "🚀 🚀",
    "1",
    "12",
    "<b>",
    "‍",
    "️",
    "🌮\x00",
    "🌮".repeat(ICON_MAX_LENGTH + 1),
    // One emoji, not several: with a second one after it, it is none anymore.
    "🌮".repeat(ICON_MAX_LENGTH),
    "🌮🚀",
    "🇩🇪🇫🇷",
    "ⓃⒶⒸⒽⓄ",
    "👍🏽🏽",
    "🌮\u{fe0f}\u{fe0f}",
    "🌮\u{200d}",
    "\u{200d}🌮",
    "🌮\u{200d}\u{200d}🚀",
    "🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}🌮",
    // A symbol that shows nothing is not a picture.
    "\u{2800}",
    // A region is at most seven tag characters long.
    "🏴\u{e0069}\u{e0067}\u{e006e}\u{e006f}\u{e0072}\u{e0065}\u{e0061}\u{e006c}\u{e007f}",
    "🌮\u{e0067}\u{e0062}\u{e007f}",
    // Tag characters are only allowed as a region after the black flag: digits and lowercase letters, with a
    // terminator.
    "🚀\u{e0061}",
    "🏴\u{e0067}\u{e0062}",
    "🏴\u{e007f}",
    "🏴\u{e0041}\u{e007f}",
    "🏴\u{e0067}\u{e007f}\u{e0061}",
    "1️",
    "12⃣",
    "a⃣",
    "⃣",
    "1️⃣🌮",
    "^",
    "`",
    "+",
    "=",
    "!",
  ];
  for (const icon of invalid) {
    assert.equal(iconProblem(icon), "invalid", JSON.stringify(icon));
  }
});

test("the limit of an icon counts characters, not the units of the input field", () => {
  const family = "👨‍👩‍👧‍👦";
  assert.equal([...family].length, 7);
  assert.equal(iconProblem(family), null);
  assert.ok("🌮".repeat(ICON_MAX_LENGTH).length <= ICON_INPUT_MAX_LENGTH, "the longest icon fits into the field");
});

test("what this browser does not know yet, the server decides", () => {
  // U+1FAC8 is an emoji since Unicode 17; older runtimes list it as unassigned.
  assert.equal(iconProblem("\u{1fac8}"), null);
  assert.equal(iconProblem("\u{1fac8}\u{200d}🌮"), null);
  // Unicode never assigns U+10FFFF: as part of a domain it passes, the server rejects it.
  assert.equal(emailProblem("ada@ex\u{10ffff}mple.com"), null);
});

test("whitespace at the edges of an icon is dropped before it is checked", () => {
  assert.equal(iconProblem(trimSpace(" 🌮 ")), null);
  assert.equal(iconProblem(trimSpace("🌮\n")), null);
  assert.equal(iconProblem(" 🌮"), "invalid");
});

test("an email address is exactly one address, as the server checks it", () => {
  const valid = [
    "ada@example.com",
    "ada.lovelace+nacho@mail.example.co.uk",
    "ada@münchen.example",
    `ada@${"a".repeat(64)}.com`,
    "a@b.c",
    "ada@exаmple.com",
    "o'brien@example.com",
    "ada_l-1/x=y@example-1.com",
    "josé@example.com",
  ];
  for (const email of valid) {
    assert.equal(emailProblem(email), null, email);
  }
  const invalid = [
    "ada",
    "ada@",
    "@example.com",
    "ada@localhost",
    "ada@example..com",
    "ada@-example.com",
    "ada@example-.com",
    "Ada <ada@example.com>",
    "ada@example.com, grace@example.com",
    "ada@example.com\nBcc: grace@example.com",
    "ada@exam ple.com",
    '"ada@example.com"@example.com',
    "ada@[127.0.0.1]",
    "ada lovelace@example.com",
    "ada​@example.com",
    "ada@example.com.",
    "ada@.example.com",
    "mailto:ada@example.com",
    "ada@example.com?subject=x",
    "ada@example.com\x00",
    "<ada@example.com>",
    "ada@@example.com",
    "ada@example.com@example.com",
    ".ada@example.com",
    "ada.@example.com",
    "a..da@example.com",
    "ada@exam_ple.com",
    "ada\u0085@example.com",
    "ada\u3164@example.com",
    "ada\u034f@example.com",
    "ada\u2800@example.com",
    "ada\u200d@example.com",
    "ada\ufe0f@example.com",
    "ada\u2065@example.com",
    "ada\u17b4@example.com",
    "ada\u{e0002}@example.com",
    "ada\u{e0100}@example.com",
  ];
  for (const email of invalid) {
    assert.equal(emailProblem(email), "invalid", JSON.stringify(email));
  }
});

test("an email address must not be missing or longer than 255 bytes", () => {
  assert.equal(emailProblem(""), "required");
  assert.equal(emailProblem(`${"a".repeat(250)}@example.com`), "too_long");
  assert.equal(emailProblem(`${"a".repeat(EMAIL_MAX_LENGTH - "@example.com".length)}@example.com`), null);
  assert.equal(emailProblem(`${"ä".repeat(122)}@example.com`), "too_long", "bytes are counted, not characters");
});

test("whitespace at the edges of an email address is dropped before it is checked", () => {
  for (const email of ["  ada@example.com ", "ada@example.com\r\n", "ada@example.com ", "\u0085ada@example.com"]) {
    assert.equal(emailProblem(trimSpace(email)), null, JSON.stringify(email));
  }
});

test("every result is a code that has a text at the field", () => {
  const results = [nameProblem(""), nameProblem("a".repeat(999)), displayNameProblem("a".repeat(999))];
  results.push(iconProblem("xx"), emailProblem(""), emailProblem("x"), emailProblem(`${"a".repeat(999)}@b.c`));
  for (const code of results) {
    assert.ok(FIELD_ERROR_CODES.includes(code), String(code));
  }
});
