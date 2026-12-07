import assert from "node:assert/strict";
import test from "node:test";
import { APP_NAME } from "../../src/constants/app.ts";
import { pageTitle } from "../../src/lib/title.ts";

test("der Titel nennt Ansicht, Space und Anwendung, vom Genauen zum Allgemeinen", () => {
  assert.equal(pageTitle(["Mitglieder", "Team Nacho"]), `Mitglieder · Team Nacho · ${APP_NAME}`);
  assert.equal(pageTitle(["Members", "Team Nacho"]), `Members · Team Nacho · ${APP_NAME}`);
  assert.equal(pageTitle(["Profil"]), `Profil · ${APP_NAME}`);
});

test("was fehlt oder leer ist, hinterlässt keine Lücke", () => {
  assert.equal(pageTitle([]), APP_NAME);
  assert.equal(pageTitle(["Einstellungen", undefined]), `Einstellungen · ${APP_NAME}`);
  assert.equal(pageTitle([null, "  ", ""]), APP_NAME);
});
