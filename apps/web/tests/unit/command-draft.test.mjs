import assert from "node:assert/strict";
import test from "node:test";
import { takesDraft } from "../../src/lib/command-draft.ts";

const CHANNEL = { conversationId: "c1", threadRootId: null };
const THREAD = { conversationId: "c1", threadRootId: "n1" };
const said = (place, author = "m1") => ({ command: "me", message: { ...place, author: { id: author } } });

test("a command that says something where it was run takes the draft along", () => {
  assert.equal(takesDraft(said(CHANNEL), CHANNEL, "m1"), true);
  assert.equal(takesDraft(said(THREAD), THREAD, "m1"), true);
  assert.equal(takesDraft({ command: "leave", left: true }, CHANNEL, "m1"), true);
});

test("what is said elsewhere, by a bot or only to the person leaves the draft to the client", () => {
  assert.equal(takesDraft(said({ conversationId: "c2", threadRootId: null }), CHANNEL, "m1"), false);
  assert.equal(takesDraft(said(CHANNEL), THREAD, "m1"), false, "/dm in a thread of that direct message");
  assert.equal(takesDraft(said(CHANNEL, "bot"), CHANNEL, "m1"), false, "a command of the Space");
  assert.equal(takesDraft({ command: "who", reply: { text: "Ada" } }, CHANNEL, "m1"), false);
});
