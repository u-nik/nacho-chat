import assert from "node:assert/strict";
import test from "node:test";
import { LOGIN_REDIRECT_COOLDOWN_MS, mayRedirectToLogin } from "../../src/lib/login-redirect.ts";

test("die erste 401 führt zur Anmeldung", () => {
  assert.equal(mayRedirectToLogin(null, 5_000), true);
});

test("eine zweite 401 kurz danach führt nicht in die Schleife", () => {
  assert.equal(mayRedirectToLogin(5_000, 5_000 + LOGIN_REDIRECT_COOLDOWN_MS - 1), false);
});

test("nach der Sperrzeit ist die Weiterleitung wieder erlaubt", () => {
  assert.equal(mayRedirectToLogin(5_000, 5_000 + LOGIN_REDIRECT_COOLDOWN_MS), true);
});
