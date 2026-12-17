import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import {
  clampSidebarWidth,
  readSidebarWidth,
  SIDEBAR_WIDTH,
  sidebarWidth,
  sidebarWidthAsShare,
  writeSidebarWidth,
} from "../../src/lib/sidebar-width.ts";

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

// Where the releases before v0.55 kept the share: `panelStorage` puts `panels:` before the key that react-resizable-panels builds for the
// group "space" with its two columns.
const SHARE_KEY = "nacho-a1-panels:react-resizable-panels:space:sidebar-column:content-column";

beforeEach(() => {
  globalThis.window = { localStorage: fakeStorage() };
});

afterEach(() => {
  delete globalThis.window;
});

test("the sidebar's width stays within its limits, in whole pixels", () => {
  assert.equal(clampSidebarWidth(300.4), 300);
  assert.equal(clampSidebarWidth(100), SIDEBAR_WIDTH.min);
  assert.equal(clampSidebarWidth(900), SIDEBAR_WIDTH.max);
});

test("only a number counts as a remembered width", () => {
  assert.equal(sidebarWidth(null, null), SIDEBAR_WIDTH.initial);
  assert.equal(sidebarWidth("312", null), 312);
  assert.equal(sidebarWidth("5000", null), SIDEBAR_WIDTH.max);
  for (const stored of ["", "wide", "NaN", "Infinity"]) {
    assert.equal(sidebarWidth(stored, null), SIDEBAR_WIDTH.initial, stored);
  }
});

test("a share remembered by an earlier release applies once more as such", () => {
  const share = JSON.stringify({ "sidebar-column": 22.5, "content-column": 77.5 });
  assert.equal(sidebarWidth(null, share), "22.5%");
  // A width in pixels wins.
  assert.equal(sidebarWidth("300", share), 300);
  for (const broken of [
    "{broken",
    "[20, 80]",
    JSON.stringify({ "content-column": 100 }),
    JSON.stringify({ "sidebar-column": 0 }),
  ]) {
    assert.equal(sidebarWidth(null, broken), SIDEBAR_WIDTH.initial, broken);
  }
});

test("the width is remembered per account in pixels and replaces the share", () => {
  window.localStorage.setItem(SHARE_KEY, JSON.stringify({ "sidebar-column": 20, "content-column": 80 }));
  assert.equal(readSidebarWidth("a1"), "20%");
  assert.equal(sidebarWidthAsShare("a1"), true);
  writeSidebarWidth("a1", 333.6);
  assert.equal(readSidebarWidth("a1"), 334);
  assert.equal(sidebarWidthAsShare("a1"), false);
  assert.equal(window.localStorage.getItem(SHARE_KEY), null);
  assert.equal(readSidebarWidth("a2"), SIDEBAR_WIDTH.initial);
});

test("a full storage keeps the share until the width in pixels is kept", () => {
  window.localStorage.setItem(SHARE_KEY, JSON.stringify({ "sidebar-column": 20, "content-column": 80 }));
  window.localStorage.setItem = () => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  writeSidebarWidth("a1", 333.6);
  assert.equal(readSidebarWidth("a1"), "20%");
  assert.equal(sidebarWidthAsShare("a1"), true);
});
