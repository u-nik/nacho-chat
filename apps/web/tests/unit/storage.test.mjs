import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import {
  clearAccountStorage,
  panelStorage,
  readAccountValue,
  readDeviceAccount,
  removeAccountValue,
  writeAccountValue,
  writeDeviceAccount,
} from "../../src/lib/storage.ts";

// Gerade so viel Web Storage, wie storage.ts verwendet.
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
  globalThis.window = { localStorage: fakeStorage() };
});

afterEach(() => {
  delete globalThis.window;
});

test("ein Wert gehört zu dem Account, für den er gemerkt wurde", () => {
  writeAccountValue("a1", "last-space", "s1");
  assert.equal(readAccountValue("a1", "last-space"), "s1");
  assert.equal(readAccountValue("a2", "last-space"), null);
});

test("Abmelden löscht alles zum Account und nichts von anderen", () => {
  writeAccountValue("a1", "last-space", "s1");
  writeAccountValue("a2", "last-space", "s2");
  window.localStorage.setItem("fremd", "bleibt");
  clearAccountStorage("a1");
  assert.equal(readAccountValue("a1", "last-space"), null);
  assert.equal(readAccountValue("a2", "last-space"), "s2");
  assert.equal(window.localStorage.getItem("fremd"), "bleibt");
});

test("verweigert der Browser den Speicher, fehlt der Wert, und nichts scheitert", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeAccountValue("a1", "last-space", "s1");
  assert.equal(readAccountValue("a1", "last-space"), null);
  clearAccountStorage("a1");
});

test("ein voller Speicher lässt das Merken still ausfallen", () => {
  const storage = fakeStorage();
  storage.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  globalThis.window = { localStorage: storage };
  writeAccountValue("a1", "last-space", "s1");
  assert.equal(readAccountValue("a1", "last-space"), null);
});

test("ein einzelner Wert lässt sich wieder entfernen", () => {
  writeAccountValue("a1", "draft:c1", "halb");
  writeAccountValue("a1", "draft:c2", "bleibt");
  removeAccountValue("a1", "draft:c1");
  assert.equal(readAccountValue("a1", "draft:c1"), null);
  assert.equal(readAccountValue("a1", "draft:c2"), "bleibt");
  removeAccountValue("a1", "draft:gab-es-nie");
});

test("Werte zu Spaces und Konversationen stehen je Kennung getrennt", () => {
  writeAccountValue("a1", "last-conversation:s1", "c1");
  writeAccountValue("a1", "last-conversation:s2", "c2");
  writeAccountValue("a1", "space-id:mein-space", "s1");
  assert.equal(readAccountValue("a1", "last-conversation:s1"), "c1");
  assert.equal(readAccountValue("a1", "last-conversation:s2"), "c2");
  assert.equal(readAccountValue("a1", "space-id:mein-space"), "s1");
  assert.equal(readAccountValue("a1", "space-id:anderer"), null);
});

test("das Gerät merkt sich den zuletzt angemeldeten Account, bis er sich abmeldet", () => {
  assert.equal(readDeviceAccount(), null);
  writeDeviceAccount("a1");
  assert.equal(readDeviceAccount(), "a1");
  // Das Abmelden eines anderen Accounts lässt den Hinweis stehen.
  clearAccountStorage("a2");
  assert.equal(readDeviceAccount(), "a1");
  clearAccountStorage("a1");
  assert.equal(readDeviceAccount(), null);
});

test("ohne Speicher kennt das Gerät keinen Account, und nichts scheitert", () => {
  globalThis.window = {
    get localStorage() {
      throw new DOMException("denied", "SecurityError");
    },
  };
  writeDeviceAccount("a1");
  removeAccountValue("a1", "draft:c1");
  assert.equal(readDeviceAccount(), null);
});

test("gemerkte Spaltenbreiten gelten nur als Objekt aus Zahlen; alles andere ist, als läge nichts da", () => {
  const storage = panelStorage("acc-1");
  storage.setItem("space", '{"sidebar-column":22.5,"content-column":77.5}');
  assert.equal(storage.getItem("space"), '{"sidebar-column":22.5,"content-column":77.5}');
  assert.equal(storage.getItem("unbekannt"), null);
  for (const broken of ["{kaputt", "null", "[20,80]", '"20"', '{"sidebar-column":"breit"}', '{"a":null}']) {
    storage.setItem("space", broken);
    assert.equal(storage.getItem("space"), null, broken);
  }
  // Die Werte liegen beim Account: Ein anderer liest sie nicht.
  storage.setItem("space", '{"a":50,"b":50}');
  assert.equal(panelStorage("acc-2").getItem("space"), null);
});
