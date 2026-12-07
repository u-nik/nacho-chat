import assert from "node:assert/strict";
import test from "node:test";
import { APP_NAME } from "../../src/constants/app.ts";
import { pageTitle } from "../../src/lib/title.ts";

test("the title names view, Space and application, from specific to general", () => {
  assert.equal(pageTitle(["Mitglieder", "Team Nacho"]), `Mitglieder · Team Nacho · ${APP_NAME}`);
  assert.equal(pageTitle(["Members", "Team Nacho"]), `Members · Team Nacho · ${APP_NAME}`);
  assert.equal(pageTitle(["Profil"]), `Profil · ${APP_NAME}`);
});

test("what is missing or empty leaves no gap", () => {
  assert.equal(pageTitle([]), APP_NAME);
  assert.equal(pageTitle(["Einstellungen", undefined]), `Einstellungen · ${APP_NAME}`);
  assert.equal(pageTitle([null, "  ", ""]), APP_NAME);
});
