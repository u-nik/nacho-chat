import assert from "node:assert/strict";
import test from "node:test";
import { appSignInLink, isAppSignIn, isDesktopShell, parseDesktopRequest } from "../../src/lib/desktop-protocol.ts";

const SPACE = "0193a5b4-0000-7000-8000-000000000001";
const CONVERSATION = "0193a5b4-0000-7000-8000-000000000002";
const MESSAGE = "0193a5b4-0000-7000-8000-000000000003";
// A code as api issues it (32 random bytes, unpadded base64url), a state and a challenge as the app sends them.
const CODE = "q2bS1oZ0Yk4xVm9zT3RQbUZWb1JkZ0xQb3B0dGVzdDE";
const STATE = "c3RhdGUtb2YtdGhlLWFwcC0xMjM";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

test("only the app's object counts as the app", () => {
  const shell = { version: 1, setBadge: async () => {}, notify: async () => true, listen: () => () => {} };
  assert.equal(isDesktopShell(shell), true);
  assert.equal(isDesktopShell(undefined), false);
  assert.equal(isDesktopShell(null), false);
  assert.equal(isDesktopShell("nachoDesktop"), false);
  // An app of another version speaks another language: the page does without it rather than misunderstand it.
  assert.equal(isDesktopShell({ ...shell, version: 2 }), false);
  assert.equal(isDesktopShell({ ...shell, notify: true }), false);
  const { listen: _, ...withoutListen } = shell;
  assert.equal(isDesktopShell(withoutListen), false);
});

test("a click on a notification opens its message", () => {
  assert.deepEqual(
    parseDesktopRequest({ type: "open", spaceId: SPACE, conversationId: CONVERSATION, messageId: MESSAGE, extra: 1 }),
    { type: "open", spaceId: SPACE, conversationId: CONVERSATION, messageId: MESSAGE },
  );
});

test("the menu opens only the dialogs it names", () => {
  assert.deepEqual(parseDesktopRequest({ type: "command", command: "switcher" }), {
    type: "command",
    command: "switcher",
  });
  assert.deepEqual(parseDesktopRequest({ type: "command", command: "shortcuts" }), {
    type: "command",
    command: "shortcuts",
  });
  assert.equal(parseDesktopRequest({ type: "command", command: "create-space" }), null);
  assert.equal(parseDesktopRequest({ type: "command" }), null);
});

test("nothing else from the app is read", () => {
  for (const data of [
    null,
    "open",
    42,
    {},
    { type: "open", spaceId: SPACE, conversationId: CONVERSATION },
    { type: "open", spaceId: "../admin", conversationId: CONVERSATION, messageId: MESSAGE },
    { type: "open", spaceId: SPACE.toUpperCase(), conversationId: CONVERSATION, messageId: MESSAGE },
    { type: "navigate", to: "https://evil.example" },
  ]) {
    assert.equal(parseDesktopRequest(data), null, JSON.stringify(data));
  }
});

test("the page hands the app the code with the state, under the installation's host", () => {
  assert.equal(
    appSignInLink("chat.example.com", CODE, STATE),
    `nacho://chat.example.com/auth/app/session?code=${CODE}&state=${STATE}`,
  );
  // With a port, as in the local cluster.
  assert.equal(
    appSignInLink("app.nacho.localhost:8443", CODE, STATE),
    `nacho://app.nacho.localhost:8443/auth/app/session?code=${CODE}&state=${STATE}`,
  );
});

test("a code or state that the server cannot have issued opens no app", () => {
  for (const [code, state] of [
    ["", STATE],
    [CODE, ""],
    ["short", STATE],
    [`${CODE}/`, STATE],
    [CODE, "short"],
    [CODE, `${STATE}&verifier=x`],
    [CODE, "a".repeat(129)],
    ["a".repeat(257), STATE],
  ]) {
    assert.equal(appSignInLink("chat.example.com", code, state), null, `${code} ${state}`);
  }
  assert.equal(appSignInLink("", CODE, STATE), null);
});

test("the confirmation takes only a sign-in that the app can have started", () => {
  assert.ok(isAppSignIn(CHALLENGE, STATE));
  for (const [challenge, state] of [
    ["", STATE],
    [CHALLENGE.slice(1), STATE],
    [`${CHALLENGE}x`, STATE],
    [`${CHALLENGE.slice(1)}=`, STATE],
    [CHALLENGE, "short"],
    [CHALLENGE, `${STATE}&x=1`],
  ]) {
    assert.equal(isAppSignIn(challenge, state), false, `${challenge} ${state}`);
  }
});
