import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import {
  accountStorageKey,
  clearAccountStorage,
  panelStorage,
  readAccountValue,
  readDeviceAccount,
  readSessionText,
  removeAccountValue,
  writeAccountValue,
  writeDeviceAccount,
  writeSessionText,
} from "../../src/lib/storage.ts";

// Just as much Web Storage as storage.ts uses.
function fakeStorage() {
  const entries = new Map();
  return {
    get length() {
      return entries.size;
    },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
  };
}

beforeEach(() => {
  globalThis.window = { localStorage: fakeStorage(), sessionStorage: fakeStorage() };
});

afterEach(() => {
  delete globalThis.window;
});

test("a value belongs to the account it was stored for", () => {
  writeAccountValue("a1", "last-space", "s1");
  assert.equal(readAccountValue("a1", "last-space"), "s1");
  assert.equal(readAccountValue("a2", "last-space"), null);
});

test("signing out deletes everything of the account and nothing of others", () => {
  writeAccountValue("a1", "last-space", "s1");
  writeAccountValue("a1", "theme", "{}");
  writeAccountValue("a2", "last-space", "s2");
  window.localStorage.setItem("fremd", "bleibt");
  writeSessionText("connect-choice", "{}");
  writeSessionText("identity-link", "secret");
  clearAccountStorage("a1");
  assert.equal(readSessionText("connect-choice"), null);
  assert.equal(readSessionText("identity-link"), null);
  assert.equal(readAccountValue("a1", "last-space"), null);
  assert.equal(readAccountValue("a1", "theme"), null);
  assert.equal(readAccountValue("a2", "last-space"), "s2");
  assert.equal(window.localStorage.getItem("fremd"), "bleibt");
});

test("the key of a value in Web Storage is the one index.html reads the colors under", () => {
  writeAccountValue("a1", "theme", "{}");
  assert.equal(accountStorageKey("a1", "theme"), "nacho-a1-theme");
  assert.equal(window.localStorage.getItem("nacho-a1-theme"), "{}");
});

test("if the browser denies storage, the value is missing, and nothing fails", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeAccountValue("a1", "last-space", "s1");
  assert.equal(readAccountValue("a1", "last-space"), null);
  clearAccountStorage("a1");
});

test("a full storage makes storing fail silently", () => {
  const storage = fakeStorage();
  storage.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  globalThis.window = { localStorage: storage };
  writeAccountValue("a1", "last-space", "s1");
  assert.equal(readAccountValue("a1", "last-space"), null);
});

test("a single value can be removed again", () => {
  writeAccountValue("a1", "draft:c1", "halb");
  writeAccountValue("a1", "draft:c2", "bleibt");
  removeAccountValue("a1", "draft:c1");
  assert.equal(readAccountValue("a1", "draft:c1"), null);
  assert.equal(readAccountValue("a1", "draft:c2"), "bleibt");
  removeAccountValue("a1", "draft:gab-es-nie");
});

test("values for Spaces and conversations are kept separate per ID", () => {
  writeAccountValue("a1", "last-conversation:s1", "c1");
  writeAccountValue("a1", "last-conversation:s2", "c2");
  writeAccountValue("a1", "space-id:mein-space", "s1");
  assert.equal(readAccountValue("a1", "last-conversation:s1"), "c1");
  assert.equal(readAccountValue("a1", "last-conversation:s2"), "c2");
  assert.equal(readAccountValue("a1", "space-id:mein-space"), "s1");
  assert.equal(readAccountValue("a1", "space-id:anderer"), null);
});

test("the device remembers the last signed-in account until it signs out", () => {
  assert.equal(readDeviceAccount(), null);
  writeDeviceAccount("a1");
  assert.equal(readDeviceAccount(), "a1");
  // Signing out another account leaves the hint in place.
  clearAccountStorage("a2");
  assert.equal(readDeviceAccount(), "a1");
  clearAccountStorage("a1");
  assert.equal(readDeviceAccount(), null);
});

test("without storage the device knows no account, and nothing fails", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeDeviceAccount("a1");
  removeAccountValue("a1", "draft:c1");
  assert.equal(readDeviceAccount(), null);
});

test("stored column widths are only valid as an object of numbers; anything else is as if nothing were there", () => {
  const storage = panelStorage("acc-1");
  storage.setItem("space", '{"sidebar-column":22.5,"content-column":77.5}');
  assert.equal(storage.getItem("space"), '{"sidebar-column":22.5,"content-column":77.5}');
  assert.equal(storage.getItem("unbekannt"), null);
  for (const broken of ["{kaputt", "null", "[20,80]", '"20"', '{"sidebar-column":"breit"}', '{"a":null}']) {
    storage.setItem("space", broken);
    assert.equal(storage.getItem("space"), null, broken);
  }
  // The values belong to the account: another one does not read them.
  storage.setItem("space", '{"a":50,"b":50}');
  assert.equal(panelStorage("acc-2").getItem("space"), null);
});
