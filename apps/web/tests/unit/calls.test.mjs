import assert from "node:assert/strict";
import test from "node:test";
import { CALL_SCREEN_SETTLE_MS } from "../../src/constants/chat.ts";
import {
  arrangeScreens,
  beganWithScreen,
  callMinutes,
  callsOnPage,
  fallsQuiet,
  gridColumns,
  keptChoice,
  offersCall,
  ringsFor,
  runningCall,
  screenClick,
  screenOrder,
  screensInTheWay,
  sendsAnything,
  shownScreens,
  takesScreenBack,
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

const sharing = (...ids) => ids.map((id) => ({ id, local: id === "me", sharing: true, screen: `track-${id}` }));
const watching = (...ids) => ids.map((id) => ({ id, local: id === "me", sharing: false, screen: null }));
const idsOf = (people) => people.map((person) => person.id);

test("screens keep the order in which they began, whatever the order of the people", () => {
  assert.deepEqual(screenOrder([], [...watching("a"), ...sharing("b")]), ["b"]);
  // Somebody before them in the list begins later.
  assert.deepEqual(screenOrder(["b"], sharing("a", "b")), ["b", "a"]);
  // Whoever stops makes room, and comes last when they begin again.
  assert.deepEqual(screenOrder(["b", "a"], [...sharing("a"), ...watching("b")]), ["a"]);
  assert.deepEqual(screenOrder(["a"], sharing("a", "b")), ["a", "b"]);
});

test("a call shows the two screens that began first, and none whose picture has not arrived", () => {
  const people = [...watching("w"), ...sharing("a", "b", "c")];
  assert.deepEqual(idsOf(shownScreens(people, ["c", "a", "b"])), ["c", "a"]);
  assert.deepEqual(idsOf(shownScreens(people, [])), []);
  // The one still on its way keeps its place: the third does not show up in between.
  const waiting = people.map((person) => (person.id === "a" ? { ...person, screen: null } : person));
  assert.deepEqual(idsOf(shownScreens(waiting, ["c", "a", "b"])), ["c"]);
  // Somebody who has left meanwhile.
  assert.deepEqual(idsOf(shownScreens(sharing("a"), ["gone", "a"])), ["a"]);
});

test("a third person waits for one of two screens; one's own is not in the way", () => {
  assert.deepEqual(idsOf(screensInTheWay([...watching("me"), ...sharing("a", "b")])), ["a", "b"]);
  assert.deepEqual(screensInTheWay([...watching("me", "b"), ...sharing("a")]), []);
  assert.deepEqual(screensInTheWay(sharing("me", "a")), []);
  // Also while the picture of the second has not arrived.
  assert.equal(screensInTheWay([...sharing("a"), { id: "b", local: false, sharing: true, screen: null }]).length, 2);
});

test("of three screens, those that have only just gone out go back, never one that ran before", () => {
  // Two began at the same moment while one ran: both newcomers see three and go back, the one that ran stays.
  const newcomer = 200;
  const running = 60_000;
  assert.equal(takesScreenBack(3, newcomer), true);
  assert.equal(takesScreenBack(3, running), false);
  assert.equal(takesScreenBack(3, CALL_SCREEN_SETTLE_MS - 1), true);
  assert.equal(takesScreenBack(3, CALL_SCREEN_SETTLE_MS), false);
  // Two have room.
  assert.equal(takesScreenBack(2, newcomer), false);
});

test("two screens of others stand side by side; in a narrow call one is large and the other small", () => {
  const screens = sharing("a", "b");
  const arranged = (chosen, narrow) => {
    const { large, small } = arrangeScreens(screens, chosen, narrow);
    return [idsOf(large), idsOf(small)];
  };
  assert.deepEqual(arranged(null, false), [["a", "b"], []]);
  assert.deepEqual(arranged(null, true), [["a"], ["b"]]);
  assert.deepEqual(arranged("b", false), [["b"], ["a"]]);
  assert.deepEqual(arranged("b", true), [["b"], ["a"]]);
  // The chosen one has stopped.
  assert.deepEqual(arranged("gone", false), [["a", "b"], []]);
});

test("one's own screen is small until the person makes it large", () => {
  const { large, small } = arrangeScreens(sharing("me", "a"), null, false);
  assert.deepEqual([idsOf(large), idsOf(small)], [["a"], ["me"]]);
  assert.deepEqual(arrangeScreens(sharing("me"), null, false).large, []);
  assert.deepEqual(idsOf(arrangeScreens(sharing("me", "a"), "me", false).large), ["me"]);
});

test("a click enlarges a screen and a second one goes back", () => {
  const both = sharing("a", "b");
  assert.deepEqual(screenClick(both, null, false, "a"), { chosen: "a", action: "enlarge" });
  assert.deepEqual(screenClick(both, "a", false, "a"), { chosen: null, action: "shrink" });
  // The other one, in the row, changes places with it.
  assert.deepEqual(screenClick(both, "a", false, "b"), { chosen: "b", action: "enlarge" });

  const own = sharing("me", "a");
  assert.deepEqual(screenClick(own, null, false, "me"), { chosen: "me", action: "enlarge" });
  assert.deepEqual(screenClick(own, "me", false, "me"), { chosen: null, action: "shrink" });
  assert.deepEqual(screenClick(own, "me", false, "a"), { chosen: null, action: "enlarge" });
  assert.deepEqual(screenClick(sharing("me"), null, false, "me"), { chosen: "me", action: "enlarge" });
});

test("a choice lasts as long as there is something to choose", () => {
  assert.equal(keptChoice(sharing("a", "b"), "a"), "a");
  assert.equal(keptChoice(sharing("me", "a"), "me"), "me");
  assert.equal(keptChoice(sharing("me"), "me"), "me");
  assert.equal(keptChoice(sharing("a", "b"), null), null);
  // The chosen one has stopped, or is the only one left: the next one to begin stands beside it again.
  assert.equal(keptChoice(sharing("b"), "a"), null);
  assert.equal(keptChoice(sharing("a"), "a"), null);
});

test("in a narrow call a tap on either screen swaps them", () => {
  const both = sharing("a", "b");
  const largeAfter = (chosen, id) =>
    idsOf(arrangeScreens(both, screenClick(both, chosen, true, id).chosen, true).large);
  for (const id of ["a", "b"]) {
    assert.deepEqual(largeAfter(null, id), ["b"]);
    assert.deepEqual(largeAfter("b", id), ["a"]);
  }
});

test("a click on a screen that is large by itself changes nothing", () => {
  assert.equal(screenClick(sharing("a"), null, false, "a"), null);
  assert.equal(screenClick(sharing("a"), null, true, "a"), null);
  // The person's own screen beside it does not take its place.
  assert.equal(screenClick(sharing("me", "a"), null, false, "a"), null);
  assert.equal(screenClick(sharing("me", "a"), null, true, "a"), null);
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

test("a call that began with a screen rings for nobody; one of an earlier release names no beginning and rings", () => {
  const begun = (startedWith) => conversation({ call: call({ startedWith }) });
  assert.equal(ringsFor(begun("screen"), ME.id, null), false);
  assert.equal(ringsFor(begun("voice"), ME.id, null), true);
  assert.equal("startedWith" in call(), false);
  assert.equal(beganWithScreen(call()), false);
  assert.equal(beganWithScreen(call({ startedWith: "screen" })), true);
  assert.equal(beganWithScreen(null), false);
});

test("a call that began with a screen falls quiet once nobody sends anything, any other goes on", () => {
  const [silent, sending] = [{ sending: false }, { sending: true }];
  const live = (place) => ({ status: "live", place });
  const shared = call({ startedWith: "screen" });
  assert.equal(fallsQuiet(live(shared), [silent, silent]), true);
  // The person alone, as after the one who shared has left.
  assert.equal(fallsQuiet(live(shared), [silent]), true);
  assert.equal(fallsQuiet(live(shared), [silent, sending]), false);
  assert.equal(fallsQuiet(live(call({ startedWith: "voice" })), [silent]), false);
  assert.equal(fallsQuiet(live(call()), [silent]), false);
  assert.equal(fallsQuiet({ status: "idle", place: null }, []), false);
  // Without the connection the others are out of sight, whatever they send.
  assert.equal(fallsQuiet({ status: "reconnecting", place: shared }, [silent]), false);
});

test("a screen counts as sent while its window is minimized, microphone and camera only while they are on", () => {
  const [on, off] = [{ isMuted: false }, { isMuted: true }];
  assert.equal(sendsAnything(undefined, undefined, undefined), false);
  assert.equal(sendsAnything(on, undefined, undefined), true);
  assert.equal(sendsAnything(off, undefined, undefined), true);
  assert.equal(sendsAnything(undefined, on, off), true);
  assert.equal(sendsAnything(undefined, off, on), true);
  assert.equal(sendsAnything(undefined, off, off), false);
});
