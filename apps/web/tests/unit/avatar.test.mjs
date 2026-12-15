import assert from "node:assert/strict";
import test from "node:test";
import { avatarLetters } from "../../src/lib/avatar.ts";
import { initials } from "../../src/lib/text.ts";

test("the 24 px avatars of a thread's summary hold one letter each", () => {
  assert.equal(avatarLetters("xs"), 1);
  assert.equal(initials("Anna Berger", avatarLetters("xs")), "A");
  assert.equal(initials("lena", avatarLetters("xs")), "L");
});

test("from 32 px on an avatar holds two letters, at 16 px none", () => {
  for (const size of ["sm", "md", "lg"]) {
    assert.equal(avatarLetters(size), 2, size);
  }
  assert.equal(initials("Anna Berger", avatarLetters("sm")), "AB");
  assert.equal(avatarLetters("2xs"), 0);
});
