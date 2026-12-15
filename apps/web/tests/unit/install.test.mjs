import assert from "node:assert/strict";
import test from "node:test";
import { installWay } from "../../src/lib/install.ts";

test("where the browser offers the app, the account menu asks it to install", () => {
  assert.equal(installWay({ inBrowser: true, standalone: undefined, offered: true }), "prompt");
  // Without an offer (Firefox, Safari on the Mac, or Chrome before it decides), nothing is offered.
  assert.equal(installWay({ inBrowser: true, standalone: undefined, offered: false }), "none");
});

test("Safari on iPhone and iPad installs only from its share menu: the profile explains the way", () => {
  assert.equal(installWay({ inBrowser: true, standalone: false, offered: false }), "home-screen");
});

test("the installed app offers nothing more", () => {
  // An app window of Chrome or Edge.
  assert.equal(installWay({ inBrowser: false, standalone: undefined, offered: false }), "installed");
  assert.equal(installWay({ inBrowser: false, standalone: undefined, offered: true }), "installed");
  // The app on the Home Screen of an iPhone.
  assert.equal(installWay({ inBrowser: true, standalone: true, offered: false }), "installed");
  assert.equal(installWay({ inBrowser: false, standalone: true, offered: false }), "installed");
});
