import assert from "node:assert/strict";
import test from "node:test";
import { APP_NAME } from "../../src/constants/app.ts";
import { pageTitle } from "../../src/lib/title.ts";

test("the title names view, Space and application, from specific to general", () => {
  assert.equal(pageTitle(["Mitglieder", "Team Nacho"], APP_NAME), `Mitglieder · Team Nacho · ${APP_NAME}`);
  assert.equal(pageTitle(["Members", "Team Nacho"], APP_NAME), `Members · Team Nacho · ${APP_NAME}`);
  assert.equal(pageTitle(["Profil"], APP_NAME), `Profil · ${APP_NAME}`);
});

test("what is missing or empty leaves no gap", () => {
  assert.equal(pageTitle([], APP_NAME), APP_NAME);
  assert.equal(pageTitle(["Einstellungen", undefined], APP_NAME), `Einstellungen · ${APP_NAME}`);
  assert.equal(pageTitle([null, "  ", ""], APP_NAME), APP_NAME);
});

test("an installation that names its app otherwise sees that name at the end", () => {
  assert.equal(pageTitle(["Profile"], "Acme Chat"), "Profile · Acme Chat");
});
