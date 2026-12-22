import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CONNECT_ENDINGS,
  CONNECT_PROBLEMS,
  chosenAtFirst,
  missing,
  shownAtTheEnd,
  toggled,
} from "../../src/lib/connect-application.ts";

const space = (id, access) => ({ id, access, name: id, icon: "", iconUrl: null });

test("only a single open space is chosen from the start", () => {
  assert.deepEqual(chosenAtFirst([space("a", "open"), space("b", "closed"), space("c", "guest")], undefined), ["a"]);
  assert.deepEqual(chosenAtFirst([space("a", "open"), space("b", "open")], undefined), []);
  assert.deepEqual(chosenAtFirst([space("b", "closed")], undefined), []);
  assert.deepEqual(chosenAtFirst([], undefined), []);
});

test("a choice made before comes back, as far as the spaces are still open", () => {
  const spaces = [space("a", "open"), space("b", "closed"), space("c", "open")];
  assert.deepEqual(chosenAtFirst(spaces, "c,b,unknown"), ["c"]);
  // Nothing chosen before stays nothing, also with a single open space.
  assert.deepEqual(chosenAtFirst([space("a", "open")], ""), []);
});

test("a space is chosen and left out again", () => {
  assert.deepEqual(toggled(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggled(["a", "b"], "a"), ["b"]);
});

test("allowing needs a space, and the password where it confirms", () => {
  assert.deepEqual(missing([], "none", ""), { spaces: true, password: false });
  assert.deepEqual(missing(["a"], "password", ""), { spaces: false, password: true });
  assert.deepEqual(missing(["a"], "password", "secret"), { spaces: false, password: false });
  assert.deepEqual(missing(["a"], "none", ""), { spaces: false, password: false });
});

test("a problem that has a place of its own on the page is not said again at the end", () => {
  assert.deepEqual(
    [undefined, ...CONNECT_PROBLEMS].filter((problem) => shownAtTheEnd(problem)),
    ["unavailable", "wait", "sign_in", "limit"],
  );
});

test("the page knows every problem the server names", () => {
  const source = readFileSync(new URL("../../../server/internal/auth/authorize.go", import.meta.url), "utf8");
  const named = [...source.matchAll(/^\tproblem[A-Z]\w*\s*= "(\w+)"$/gm)].map((match) => match[1]);
  assert.deepEqual(named.sort(), [...CONNECT_ENDINGS, ...CONNECT_PROBLEMS].sort());
});
