import assert from "node:assert/strict";
import test from "node:test";
import { linkSecret, localReturnTo, passwordProblem, providerName, secondStep } from "../../src/lib/sign-in.ts";

test("a new password follows the rules of the server", () => {
  assert.equal(passwordProblem("", "ada@example.com"), "required");
  assert.equal(passwordProblem("123456789", "ada@example.com"), "too_short");
  assert.equal(passwordProblem("0123456789", "ada@example.com"), null);
  // Characters, not UTF-16 units: ten emoji are ten characters.
  assert.equal(passwordProblem("🔑".repeat(10), "ada@example.com"), null);
  assert.equal(passwordProblem("🔑".repeat(9), "ada@example.com"), "too_short");
  // At most 1024 bytes in UTF-8.
  assert.equal(passwordProblem("a".repeat(1024), "ada@example.com"), null);
  assert.equal(passwordProblem("ä".repeat(513), "ada@example.com"), "too_long");
  assert.equal(passwordProblem(" Ada@Example.com ", "ada@example.com"), "not_allowed");
  assert.equal(passwordProblem("ada@example.com", ""), null);
});

test("the secret of a link comes from the fragment and nowhere else", () => {
  const secret = "A".repeat(42) + "_";
  assert.equal(linkSecret(`#${secret}`), secret);
  assert.equal(linkSecret(secret), secret);
  assert.equal(linkSecret(""), null);
  assert.equal(linkSecret("#short"), null);
  assert.equal(linkSecret(`#${secret}x`), null);
  assert.equal(linkSecret(`#${"A".repeat(42)}=`), null);
});

test("a return address leads only to a page of this application", () => {
  assert.equal(localReturnTo("/s/acme"), "/s/acme");
  assert.equal(localReturnTo("/invitations/abc?x=1"), "/invitations/abc?x=1");
  assert.equal(localReturnTo("/app-sign-in?challenge=a&state=b"), "/app-sign-in?challenge=a&state=b");
  for (const value of [
    undefined,
    "",
    "s/acme",
    "//evil.example/",
    "/\\evil.example",
    "https://evil.example/",
    "/auth/login",
    "/api/v1/account",
    "/ws",
    "/hooks/x",
    "/s/../auth/login",
  ]) {
    assert.equal(localReturnTo(value), undefined, String(value));
  }
});

test("a provider is named by the installation's list, or by its ID once it is gone", () => {
  const providers = [
    { id: "google", name: "Google" },
    { id: "company", name: "Company login" },
  ];
  assert.equal(providerName(providers, "company"), "Company login");
  assert.equal(providerName(providers, "gone"), "gone");
  assert.equal(providerName([], "google"), "google");
});

test("the second step asks for the passkey first, and for a code where this browser has none", () => {
  assert.deepEqual(secondStep(["one_time_code"], true), { page: "code", factors: undefined });
  assert.deepEqual(secondStep(["passkey"], true), { page: "passkey", factors: "passkey" });
  assert.deepEqual(secondStep(["passkey", "one_time_code"], true), { page: "passkey", factors: "both" });
  assert.deepEqual(secondStep(["passkey"], false), { page: "code", factors: "passkey" });
  assert.deepEqual(secondStep(["passkey", "one_time_code"], false), { page: "code", factors: "both" });
  // A server of the release before does not say which.
  assert.deepEqual(secondStep(undefined, true), { page: "code", factors: undefined });
});
