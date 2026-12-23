import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CONNECT_ENDINGS,
  CONNECT_PROBLEMS,
  chosenAtFirst,
  keptChoice,
  missing,
  rememberedChoice,
  removeConnection,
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
  assert.deepEqual(chosenAtFirst(spaces, ["c", "b", "unknown"]), ["c"]);
  // Nothing chosen before stays nothing, also with a single open space.
  assert.deepEqual(chosenAtFirst([space("a", "open")], []), []);
});

test("a choice holds for the request and the account it was made for", () => {
  const stored = keptChoice({ request: "r1", account: "a1", spaces: ["s1", "s2"], write: true });
  assert.deepEqual(rememberedChoice(stored, "r1", "a1"), { spaces: ["s1", "s2"], write: true });
  assert.equal(rememberedChoice(stored, "r2", "a1"), null);
  assert.equal(rememberedChoice(stored, "r1", "a2"), null);
  for (const broken of [null, "", "{", "null", "7", '{"request":"r1","account":"a1"}']) {
    assert.equal(rememberedChoice(broken, "r1", "a1"), null);
  }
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

test("an application that was disconnected leaves the list, and nothing else changes", () => {
  const list = { endpoint: "https://nacho.example/mcp", items: [{ id: "a" }, { id: "b" }] };
  assert.deepEqual(removeConnection(list, "a"), { endpoint: list.endpoint, items: [{ id: "b" }] });
  assert.deepEqual(removeConnection(list, "gone"), list);
  assert.equal(removeConnection(undefined, "a"), undefined);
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
