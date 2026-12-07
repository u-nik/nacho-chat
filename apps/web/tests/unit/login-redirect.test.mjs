import assert from "node:assert/strict";
import test from "node:test";
import { LOGIN_REDIRECT_COOLDOWN_MS, mayRedirectToLogin } from "../../src/lib/login-redirect.ts";

test("the first 401 leads to sign-in", () => {
  assert.equal(mayRedirectToLogin(null, 5_000), true);
});

test("a second 401 shortly after does not lead into a loop", () => {
  assert.equal(mayRedirectToLogin(5_000, 5_000 + LOGIN_REDIRECT_COOLDOWN_MS - 1), false);
});

test("after the cooldown the redirect is allowed again", () => {
  assert.equal(mayRedirectToLogin(5_000, 5_000 + LOGIN_REDIRECT_COOLDOWN_MS), true);
});
