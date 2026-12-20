import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { createAppHotkeysStore } from "@tanstack/react-hotkeys";
import { HOTKEYS } from "../../src/constants/hotkeys.ts";
import {
  accountHotkeys,
  declaredFor,
  hotkeysSettingKey,
  onlyOutsideText,
  readCustomHotkeys,
  readHotkeySync,
  sameHotkeys,
  sanitizeHotkeys,
  syncStart,
  writeCustomHotkeys,
  writeHotkeySync,
} from "../../src/lib/hotkeys.ts";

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
  globalThis.window = { localStorage: fakeStorage() };
});

afterEach(() => {
  delete globalThis.window;
});

test("only known shortcuts with a binding the library understands count", () => {
  assert.deepEqual(
    sanitizeHotkeys({
      "threads.open": ["G", "T"],
      "search.open": "Mod+Shift+S",
      "pins.toggle": null,
      "gone.away": "Mod+J",
      "switcher.open": 42,
      "shortcuts.show": ["G", 7],
    }),
    { "threads.open": ["G", "T"], "search.open": "Mod+Shift+S", "pins.toggle": null },
  );
  for (const value of [null, "Mod+K", ["Mod+K"], 3]) {
    assert.deepEqual(sanitizeHotkeys(value), {});
  }
});

test("the device keeps a sequence per account and forgets what is no binding", () => {
  writeCustomHotkeys("a1", { "threads.open": ["G", "T"] });
  assert.deepEqual(readCustomHotkeys("a1"), { "threads.open": ["G", "T"] });
  assert.deepEqual(readCustomHotkeys("a2"), {});
  writeCustomHotkeys("a1", {});
  assert.equal(window.localStorage.getItem("nacho-a1-hotkeys"), null);
  window.localStorage.setItem("nacho-a1-hotkeys", "{broken");
  assert.deepEqual(readCustomHotkeys("a1"), {});
});

test("each device decides for itself whether it syncs", () => {
  assert.equal(readHotkeySync("a1"), false);
  writeHotkeySync("a1", true);
  assert.equal(readHotkeySync("a1"), true);
  assert.equal(readHotkeySync("a2"), false);
  writeHotkeySync("a1", false);
  assert.equal(window.localStorage.getItem("nacho-a1-hotkeys-sync"), null);
});

test("macOS keeps its bindings apart from the other systems", () => {
  assert.equal(hotkeysSettingKey("mac"), "hotkeys-mac");
  assert.equal(hotkeysSettingKey("windows"), "hotkeys-other");
  assert.equal(hotkeysSettingKey("linux"), "hotkeys-other");
});

test("turning on syncing: the account's bindings win, the device's own go only after confirmation", () => {
  const device = { "threads.open": ["G", "T"] };
  const account = { "search.open": ["G", "S"] };
  // The account keeps none yet: it gets the device's.
  assert.deepEqual(syncStart(device, null), { kind: "upload" });
  assert.deepEqual(syncStart({}, null), { kind: "upload" });
  // Nothing of the device's own would be lost.
  assert.deepEqual(syncStart({}, account), { kind: "adopt", hotkeys: account });
  assert.deepEqual(syncStart({ "search.open": ["G", "S"] }, account), { kind: "adopt", hotkeys: account });
  // Different bindings on both sides: the account's replace the device's once the person confirms it.
  assert.deepEqual(syncStart(device, account), { kind: "confirm", hotkeys: account });
  // Defaults in the account count as bindings of their own.
  assert.deepEqual(syncStart(device, {}), { kind: "confirm", hotkeys: {} });
});

test("the account keeps bindings only once its value has a version", () => {
  assert.equal(accountHotkeys(undefined), null);
  assert.equal(accountHotkeys({ key: "hotkeys-mac", value: null }), null);
  assert.deepEqual(accountHotkeys({ key: "hotkeys-mac", value: {}, etag: '"1"' }), {});
  assert.deepEqual(
    accountHotkeys({ key: "hotkeys-mac", value: { "threads.open": ["G", "T"], "gone.away": "Mod+J" }, etag: '"2"' }),
    { "threads.open": ["G", "T"] },
  );
});

test("bindings are the same if every shortcut has the same one", () => {
  assert.equal(sameHotkeys({ "threads.open": ["G", "T"] }, { "threads.open": ["G", "T"] }), true);
  assert.equal(sameHotkeys({ "threads.open": ["G", "T"] }, { "threads.open": ["T", "G"] }), false);
  assert.equal(sameHotkeys({ "threads.open": ["G", "T"] }, { "threads.open": "G" }), false);
  assert.equal(sameHotkeys({ "pins.toggle": null }, {}), false);
  assert.equal(sameHotkeys({}, {}), true);
});

test("a sequence without Ctrl or Command at its start works only outside text fields", () => {
  assert.equal(onlyOutsideText(["G", "T"], "mac"), true);
  assert.equal(onlyOutsideText(["Alt+G", "T"], "windows"), true);
  assert.equal(onlyOutsideText(["Mod+K", "T"], "mac"), false);
  assert.equal(onlyOutsideText(["Control+K", "T"], "linux"), false);
  assert.equal(onlyOutsideText("Alt+ArrowDown", "mac"), false);
  assert.equal(onlyOutsideText(null, "mac"), false);
});

test("a shortcut that also fires in the composer leaves the rule for text fields to its sequence", () => {
  const declarations = declaredFor({ "conversation.next": ["G", "N"], "conversation.previous": "Mod+J" });
  assert.deepEqual(declarations["conversation.next"].options, { ignoreInputs: "auto" });
  // A combination keeps what the shortcut declares.
  assert.deepEqual(declarations["conversation.previous"].options, { ignoreInputs: false });
  assert.equal(declarations["threads.open"], HOTKEYS["threads.open"]);
  assert.deepEqual(declaredFor({}), HOTKEYS);
});

test("the microphone in a call comes before the element with the focus, also with a person's own binding", () => {
  // A menu button with the focus would otherwise take Space for itself (3.29: anywhere while in a call).
  assert.deepEqual(HOTKEYS["call.microphone"].options, { ignoreInputs: false, capture: true });
  const declarations = declaredFor({ "call.microphone": ["G", "M"] });
  assert.deepEqual(declarations["call.microphone"].options, { ignoreInputs: "auto", capture: true });
});

test("a sequence conflicts with every binding equal to its first step", () => {
  const store = createAppHotkeysStore(HOTKEYS, { customHotkeys: { "threads.open": ["G", "T"] } });
  const ids = (conflicts) => conflicts.map((conflict) => conflict.id);
  // Starting with the quick switcher's combination: the switcher would open at the first step.
  assert.deepEqual(ids(store.findConflicts("search.open", ["Mod+K", "S"])), ["switcher.open"]);
  // A combination equal to the first step of another shortcut's sequence.
  assert.deepEqual(ids(store.findConflicts("search.open", "G")), ["threads.open"]);
  assert.deepEqual(ids(store.findConflicts("search.open", ["G", "T"])), ["threads.open"]);
  assert.deepEqual(ids(store.findConflicts("search.open", ["G", "S"])), []);
  // The shortcut's own binding is no conflict.
  assert.deepEqual(ids(store.findConflicts("threads.open", ["G", "H"])), []);
});
