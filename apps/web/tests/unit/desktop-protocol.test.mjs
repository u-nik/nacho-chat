import assert from "node:assert/strict";
import test from "node:test";
import { isAppSignIn, isDesktopShell, parseDesktopMedia, parseDesktopRequest } from "../../src/lib/desktop-protocol.ts";

const SPACE = "0193a5b4-0000-7000-8000-000000000001";
const CONVERSATION = "0193a5b4-0000-7000-8000-000000000002";
const MESSAGE = "0193a5b4-0000-7000-8000-000000000003";
// A state and a challenge as the app sends them.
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
  // The devices are an addition: whatever stands there, badge and notifications go on.
  for (const media of [undefined, null, "microphone", 7, [{}], ["microphone"]]) {
    assert.equal(isDesktopShell({ ...shell, media }), true, JSON.stringify(media));
  }
});

test("of what the app names, the page takes what it knows", () => {
  assert.deepEqual(parseDesktopMedia(["microphone", "camera"]), ["microphone", "camera"]);
  assert.deepEqual(parseDesktopMedia(["camera"]), ["camera"]);
  assert.deepEqual(parseDesktopMedia(["microphone", "camera", "screen"]), ["microphone", "camera", "screen"]);
  assert.deepEqual(parseDesktopMedia(["screen", "keyboard", 1, null, "microphone", "screen"]), [
    "microphone",
    "screen",
  ]);
  // An app from before the field names nothing.
  for (const media of [undefined, null, [], "microphone", { 0: "microphone", length: 1 }, true, ["Microphone"], [[]]]) {
    assert.deepEqual(parseDesktopMedia(media), [], JSON.stringify(media));
  }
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

test("the app says that its window was closed", () => {
  assert.deepEqual(parseDesktopRequest({ type: "closed", extra: 1 }), { type: "closed" });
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
