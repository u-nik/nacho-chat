import assert from "node:assert/strict";
import test from "node:test";
import { DEV_BUILD, differingBuild, RELOAD_COOLDOWN_MS, shouldReload } from "../../src/lib/version.ts";

const base = { clientBuild: "a", serverBuild: "b", lastReloadAt: null, now: 1_000_000, busy: false };

test("lädt neu, wenn der Server einen anderen Build meldet", () => {
  assert.equal(shouldReload(base), true);
});

test("lädt nicht neu bei gleichem Build", () => {
  assert.equal(shouldReload({ ...base, serverBuild: "a" }), false);
});

test("lädt nicht neu, solange die Person beschäftigt ist", () => {
  assert.equal(shouldReload({ ...base, busy: true }), false);
});

test("höchstens ein Reload je Sperrzeit", () => {
  assert.equal(shouldReload({ ...base, lastReloadAt: base.now - RELOAD_COOLDOWN_MS + 1 }), false);
  assert.equal(shouldReload({ ...base, lastReloadAt: base.now - RELOAD_COOLDOWN_MS }), true);
});

test("lädt unter dem Vite-Server nie neu", () => {
  assert.equal(shouldReload({ ...base, clientBuild: DEV_BUILD }), false);
});

test("ein abweichender Build zählt, gleich ob WebSocket oder API ihn meldet", () => {
  assert.equal(differingBuild("a", ["a", "b"]), "b");
  assert.equal(differingBuild("a", ["b", "a"]), "b");
});

test("ohne Meldung oder bei gleichem Build gibt es nichts zu tun", () => {
  assert.equal(differingBuild("a", [null, undefined, ""]), null);
  assert.equal(differingBuild("a", ["a", "a"]), null);
});
