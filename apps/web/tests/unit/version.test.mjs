import assert from "node:assert/strict";
import test from "node:test";
import { DEV_BUILD, differingBuild, RELOAD_COOLDOWN_MS, shouldReload } from "../../src/lib/version.ts";

const base = { clientBuild: "a", serverBuild: "b", lastReloadAt: null, now: 1_000_000, busy: false };

test("reloads when the server reports a different build", () => {
  assert.equal(shouldReload(base), true);
});

test("does not reload on the same build", () => {
  assert.equal(shouldReload({ ...base, serverBuild: "a" }), false);
});

test("does not reload while the person is busy", () => {
  assert.equal(shouldReload({ ...base, busy: true }), false);
});

test("at most one reload per cooldown", () => {
  assert.equal(shouldReload({ ...base, lastReloadAt: base.now - RELOAD_COOLDOWN_MS + 1 }), false);
  assert.equal(shouldReload({ ...base, lastReloadAt: base.now - RELOAD_COOLDOWN_MS }), true);
});

test("never reloads under the Vite server", () => {
  assert.equal(shouldReload({ ...base, clientBuild: DEV_BUILD }), false);
});

test("a differing build counts, whether the WebSocket or the API reports it", () => {
  assert.equal(differingBuild("a", ["a", "b"]), "b");
  assert.equal(differingBuild("a", ["b", "a"]), "b");
});

test("without a report or with the same build there is nothing to do", () => {
  assert.equal(differingBuild("a", [null, undefined, ""]), null);
  assert.equal(differingBuild("a", ["a", "a"]), null);
});
