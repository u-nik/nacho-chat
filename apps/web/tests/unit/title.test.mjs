import assert from "node:assert/strict";
import test from "node:test";
import { PRODUCT_NAME } from "../../src/constants/app.ts";
import { pageTitle } from "../../src/lib/title.ts";

test("the title names view, Space and application, from specific to general", () => {
  assert.equal(pageTitle(["Mitglieder", "Team Nacho"], PRODUCT_NAME), `Mitglieder · Team Nacho · ${PRODUCT_NAME}`);
  assert.equal(pageTitle(["Members", "Team Nacho"], PRODUCT_NAME), `Members · Team Nacho · ${PRODUCT_NAME}`);
  assert.equal(pageTitle(["Profil"], PRODUCT_NAME), `Profil · ${PRODUCT_NAME}`);
});

test("what is missing or empty leaves no gap", () => {
  assert.equal(pageTitle([], PRODUCT_NAME), PRODUCT_NAME);
  assert.equal(pageTitle(["Einstellungen", undefined], PRODUCT_NAME), `Einstellungen · ${PRODUCT_NAME}`);
  assert.equal(pageTitle([null, "  ", ""], PRODUCT_NAME), PRODUCT_NAME);
});

test("an installation that names its app otherwise sees that name at the end", () => {
  assert.equal(pageTitle(["Profile"], "Acme Chat"), "Profile · Acme Chat");
});
