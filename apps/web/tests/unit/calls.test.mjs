import assert from "node:assert/strict";
import test from "node:test";
import {
  callMinutes,
  callsOnPage,
  gridColumns,
  offersCall,
  ringsFor,
  runningCall,
  sharerOf,
} from "../../src/lib/calls.ts";

const MIA = { id: "m-mia", kind: "person", name: "Mia", avatarUrl: null, status: "active", guest: false };
const ME = { ...MIA, id: "m-me", name: "Me" };

function call(overrides = {}) {
  return {
    id: "k1",
    conversationId: "c1",
    messageId: "n1",
    startedAt: "2030-03-05T12:00:00Z",
    endedAt: null,
    people: 1,
    present: [MIA],
    ...overrides,
  };
}

function conversation(overrides = {}) {
  return { kind: "dm", membership: { lastReadSeq: 0 }, archivedAt: null, shared: null, call: call(), ...overrides };
}

test("a call is offered to the members of a conversation, not in an archived or shared one, and only with a media server", () => {
  assert.equal(offersCall(conversation(), true), true);
  assert.equal(offersCall(conversation(), false), false);
  assert.equal(offersCall(conversation({ membership: null }), true), false);
  assert.equal(offersCall(conversation({ archivedAt: "2030-03-05T12:00:00Z" }), true), false);
  assert.equal(offersCall(conversation({ shared: { spaceName: "Other" } }), true), false);
  // A pod of the previous release names no sharing.
  const { shared, ...old } = conversation();
  assert.equal(offersCall(old, true), true);
});

test("where only certain people may post, only they start a call; everybody joins one that runs", () => {
  const reads = { lastReadSeq: 0, canPost: false };
  assert.equal(offersCall(conversation({ membership: reads, call: null }), true), false);
  assert.equal(offersCall(conversation({ membership: reads }), true), true);
  assert.equal(offersCall(conversation({ membership: { ...reads, canPost: true }, call: null }), true), true);
});

test("a page offers calls with a media server, the devices and WebRTC", () => {
  const all = { installation: true, devices: true, webRtc: true };
  assert.equal(callsOnPage(all), true);
  assert.equal(callsOnPage({ ...all, installation: false }), false);
  // The desktop app names microphone and camera only where it lets its page use them (tests/unit/desktop.test.mjs).
  assert.equal(callsOnPage({ ...all, devices: false }), false);
  // A web view without WebRTC.
  assert.equal(callsOnPage({ ...all, webRtc: false }), false);
});

test("only a call that has not ended runs; a pod of the previous release names none", () => {
  assert.equal(runningCall(conversation())?.id, "k1");
  assert.equal(runningCall(conversation({ call: call({ endedAt: "2030-03-05T12:10:00Z" }) })), null);
  assert.equal(runningCall(conversation({ call: null })), null);
  const { call: _, ...old } = conversation();
  assert.equal(runningCall(old), null);
});

test("a call lasts whole minutes, a running one up to now; under a minute is none", () => {
  assert.equal(callMinutes(call({ endedAt: "2030-03-05T12:12:20Z" }), 0), 12);
  assert.equal(callMinutes(call({ endedAt: "2030-03-05T12:00:20Z" }), 0), 0);
  assert.equal(callMinutes(call(), Date.parse("2030-03-05T12:03:40Z")), 4);
  // A clock behind the server's does not make it negative.
  assert.equal(callMinutes(call(), Date.parse("2030-03-05T11:59:00Z")), 0);
});

test("the grid is as square as the tiles allow, with at most four columns", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9, 10, 16, 50].map(gridColumns), [1, 2, 2, 2, 3, 3, 4, 4, 4]);
});

test("one person shows their screen at a time: the first one who does", () => {
  const people = [
    { id: "a", screen: null },
    { id: "b", screen: "track-b" },
    { id: "c", screen: "track-c" },
  ];
  assert.equal(sharerOf(people)?.id, "b");
  assert.equal(sharerOf([{ id: "a", screen: null }]), null);
});

test("a call in a direct message rings for whoever is not in it yet, while somebody is", () => {
  assert.equal(ringsFor(conversation(), ME.id, null), true);
  assert.equal(ringsFor(conversation({ kind: "group_dm" }), ME.id, null), true);
  // Not in a channel, not once the person is in it or joins it, not while nobody is in it.
  assert.equal(ringsFor(conversation({ kind: "public" }), ME.id, null), false);
  assert.equal(ringsFor(conversation({ call: call({ present: [MIA, ME] }) }), ME.id, null), false);
  assert.equal(ringsFor(conversation(), ME.id, "k1"), false);
  assert.equal(ringsFor(conversation({ call: call({ present: [] }) }), ME.id, null), false);
  assert.equal(ringsFor(conversation({ call: call({ endedAt: "2030-03-05T12:10:00Z" }) }), ME.id, null), false);
  // Another call of the person's does not keep this one from ringing.
  assert.equal(ringsFor(conversation(), ME.id, "k2"), true);
});
