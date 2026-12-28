import assert from "node:assert/strict";
import test from "node:test";
import {
  channelGroupNameProblem,
  dropMark,
  dropPosition,
  expectedGroups,
  expectedList,
  groupChannels,
  groupOf,
  moveGroup,
  placeChannel,
  placeInGroup,
  releaseChannel,
  sectionState,
  sidebarOrder,
  withCreatedGroup,
  withLeadingEmoji,
  withSection,
} from "../../src/lib/channel-groups.ts";

function channel(id, { unread = 0, mentions = 0, muted = false, archived = false } = {}) {
  return {
    id,
    kind: "public",
    name: id,
    archivedAt: archived ? "2026-12-01T00:00:00Z" : null,
    membership: {
      unreadCount: unread,
      mentionCount: mentions,
      notificationLevel: muted ? "muted" : "all",
      lastReadSeq: 0,
      joinedAt: "2026-12-01T00:00:00Z",
    },
  };
}

function group(id, conversationIds, collapsed = false) {
  return { id, name: id, collapsed, conversationIds };
}

const ids = (list) => list.map((entry) => entry.id);

test("the groups come first in their order with their channels in theirs, then the channels in no group", () => {
  const channels = [channel("a"), channel("b"), channel("c"), channel("d")];
  const grouped = groupChannels([group("release", ["c", "a"]), group("team", ["d"])], channels);
  assert.deepEqual(
    grouped.groups.map((view) => [view.group.id, ids(view.channels)]),
    [
      ["release", ["c", "a"]],
      ["team", ["d"]],
    ],
  );
  assert.deepEqual(ids(grouped.channels), ["b"]);
});

test("a group leaves out channels the person has left and shows a channel in one group at most", () => {
  // "gone" was left: the list of conversations no longer has it.
  const grouped = groupChannels([group("one", ["gone", "a"]), group("two", ["a", "b"])], [channel("a"), channel("b")]);
  assert.deepEqual(ids(grouped.groups[0].channels), ["a"]);
  assert.deepEqual(ids(grouped.groups[1].channels), ["b"]);
  assert.deepEqual(grouped.channels, []);
});

test("an empty group stays, and without groups every channel is in none", () => {
  const channels = [channel("a")];
  assert.deepEqual(groupChannels([group("empty", [])], channels).groups[0].channels, []);
  assert.deepEqual(ids(groupChannels([], channels).channels), ["a"]);
});

test("a group sums the unread messages and the mentions of its channels; a muted one counts only its mentions", () => {
  const channels = [
    channel("a", { unread: 3 }),
    channel("b", { unread: 5, mentions: 1, muted: true }),
    channel("c", { unread: 2, mentions: 2 }),
  ];
  const [view] = groupChannels([group("all", ["a", "b", "c"])], channels).groups;
  assert.equal(view.unread, 5);
  assert.equal(view.mentions, 3);
});

test("an archived channel stays in its group and counts like any other; one the person left is gone from it", () => {
  const channels = [channel("a", { unread: 1 }), channel("old", { unread: 4, mentions: 1, archived: true })];
  const grouped = groupChannels([group("g", ["old", "left", "a"])], channels);
  assert.deepEqual(ids(grouped.groups[0].channels), ["old", "a"]);
  assert.deepEqual(grouped.channels, []);
  assert.equal(grouped.groups[0].unread, 5);
  assert.equal(grouped.groups[0].mentions, 1);
});

test("the shortcuts skip the channels of a collapsed group, except the current one and when only unread counts", () => {
  const channels = [channel("a"), channel("b", { unread: 1 }), channel("c"), channel("d")];
  const grouped = groupChannels([group("closed", ["a", "b"], true), group("open", ["c"])], channels);
  const directs = [{ ...channel("dm"), kind: "dm" }];
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, null, false, undefined)), ["c", "d", "dm"]);
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, "b", false, undefined)), ["b", "c", "d", "dm"]);
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, null, true, undefined)), ["a", "b", "c", "d", "dm"]);
});

test("the shortcuts skip a collapsed section the same way", () => {
  const channels = [channel("a"), channel("b", { unread: 1 }), channel("c")];
  const grouped = groupChannels([group("open", ["a"])], channels);
  const directs = [
    { ...channel("dm"), kind: "dm" },
    { ...channel("dm2", { unread: 2 }), kind: "dm" },
  ];
  const channelsClosed = [
    { section: "channels", collapsed: true },
    { section: "directs", collapsed: false },
  ];
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, null, false, channelsClosed)), ["a", "dm", "dm2"]);
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, "c", false, channelsClosed)), ["a", "c", "dm", "dm2"]);
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, null, true, channelsClosed)), ["a", "b", "c", "dm", "dm2"]);
  const directsClosed = [{ section: "directs", collapsed: true }];
  assert.deepEqual(ids(sidebarOrder([], grouped, directs, null, false, directsClosed)), ["a", "b", "c"]);
});

test("the favorites come first for the shortcuts, unless their section is collapsed", () => {
  const favorites = [channel("star", { unread: 1 }), { ...channel("star-dm"), kind: "dm" }];
  const grouped = groupChannels([group("open", ["star", "a"])], [channel("a"), channel("b")]);
  const directs = [{ ...channel("dm"), kind: "dm" }];
  const order = (currentId, unreadOnly, sections) =>
    ids(sidebarOrder(favorites, grouped, directs, currentId, unreadOnly, sections));
  assert.deepEqual(order(null, false, undefined), ["star", "star-dm", "a", "b", "dm"]);
  const closed = [
    { section: "favorites", collapsed: true },
    { section: "channels", collapsed: false },
    { section: "directs", collapsed: false },
  ];
  assert.deepEqual(order(null, false, closed), ["a", "b", "dm"]);
  assert.deepEqual(order("star-dm", false, closed), ["star-dm", "a", "b", "dm"]);
  assert.deepEqual(order(null, true, closed), ["star", "star-dm", "a", "b", "dm"]);
});

test("a section says whether it is collapsed, and one the server does not name says nothing", () => {
  // A server of the previous release leaves the sections out, or the one it does not know yet.
  assert.equal(sectionState(undefined, "channels"), null);
  const sections = [
    { section: "channels", collapsed: false },
    { section: "directs", collapsed: true },
  ];
  assert.equal(sectionState(sections, "favorites"), null);
  assert.equal(sectionState(sections, "channels"), false);
  assert.equal(sectionState(sections, "directs"), true);
  const toggled = withSection(sections, "channels", true);
  assert.equal(sectionState(toggled, "channels"), true);
  assert.equal(sectionState(toggled, "directs"), true);
  assert.equal(toggled.length, 2);
  assert.deepEqual(withSection(undefined, "directs", true), [{ section: "directs", collapsed: true }]);
});

test("collapsing a section changes the list's sections and keeps its groups, and the other way round", () => {
  const list = { items: [group("a", ["x"])], sections: [{ section: "channels", collapsed: false }] };
  const collapsed = expectedList(list, { kind: "section", section: "channels", collapsed: true });
  assert.deepEqual(collapsed.items, list.items);
  assert.equal(sectionState(collapsed.sections, "channels"), true);
  const renamed = expectedList(list, { kind: "update", groupId: "a", name: "A" });
  assert.deepEqual(renamed.sections, list.sections);
  assert.equal(renamed.items[0].name, "A");
});

test("an emoji goes at the start of a group's name, in place of one that is there", () => {
  assert.equal(withLeadingEmoji("Experimente", "🧪"), "🧪 Experimente");
  assert.equal(withLeadingEmoji("🚀 Release", "🧪"), "🧪 Release");
  assert.equal(withLeadingEmoji("🚀Release", "🧪"), "🧪 Release");
  // An emoji of several code points goes as a whole: a flag, a family, a skin tone.
  assert.equal(withLeadingEmoji("🇩🇪 Team", "☕"), "☕ Team");
  assert.equal(withLeadingEmoji("👩‍👩‍👧 Familie", "🏠"), "🏠 Familie");
  assert.equal(withLeadingEmoji("👍🏽 Gut", "✅"), "✅ Gut");
  // A sign that is text on its own is an emoji with a skin tone, also without U+FE0F, as the picker inserts it.
  assert.equal(withLeadingEmoji("✌🏽 Projekte", "🚀"), "🚀 Projekte");
  assert.equal(withLeadingEmoji("🕵🏻 Recherche", "🔎"), "🔎 Recherche");
  // An emoji newer than the runtime's Unicode (Emoji 16), also one that is only reserved for emoji there.
  assert.equal(withLeadingEmoji("\u{1FAEA} Neu", "🧪"), "🧪 Neu");
  // One far from being assigned: it guards the case once the runtime knows the one above.
  assert.equal(withLeadingEmoji("\u{1FC00} Neu", "🧪"), "🧪 Neu");
  assert.equal(withLeadingEmoji("", "📦"), "📦");
  assert.equal(withLeadingEmoji("  ", "📦"), "📦");
  assert.equal(withLeadingEmoji("1️⃣ Planung", "📅"), "📅 Planung");
  assert.equal(withLeadingEmoji("❤️ Team", "☕"), "☕ Team");
  // Letters and digits at the start stay, and so do signs that are text, not emoji.
  assert.equal(withLeadingEmoji("2025 Planung", "📅"), "📅 2025 Planung");
  assert.equal(withLeadingEmoji("® Marke", "🧪"), "🧪 ® Marke");
  assert.equal(withLeadingEmoji("★ Favoriten", "🚀"), "🚀 ★ Favoriten");
  assert.equal(withLeadingEmoji("♪ Musik", "🎧"), "🎧 ♪ Musik");
  assert.equal(withLeadingEmoji("#Release", "🚀"), "🚀 #Release");
});

test("a channel goes into one group at a time, at its place or at the end", () => {
  const groups = [group("one", ["a", "b"]), group("two", ["c"])];
  assert.deepEqual(
    placeChannel(groups, "a", "two").map((entry) => entry.conversationIds),
    [["b"], ["c", "a"]],
  );
  assert.deepEqual(placeChannel(groups, "a", "two", 0)[1].conversationIds, ["a", "c"]);
  // Within its own group it moves; the place counts the group without it.
  assert.deepEqual(placeChannel(groups, "a", "one", 1)[0].conversationIds, ["b", "a"]);
  assert.deepEqual(placeChannel(groups, "a", "one", 9)[0].conversationIds, ["b", "a"]);
  assert.deepEqual(groupOf(placeChannel(groups, "c", "one"), "c")?.id, "one");
});

test("a channel leaves its group, and a group moves among the others", () => {
  const groups = [group("one", ["a"]), group("two", []), group("three", [])];
  assert.equal(groupOf(releaseChannel(groups, "a"), "a"), null);
  assert.deepEqual(ids(moveGroup(groups, "three", 0)), ["three", "one", "two"]);
  assert.deepEqual(ids(moveGroup(groups, "one", 5)), ["two", "three", "one"]);
});

test("a drop counts its place in the list without the dragged channel", () => {
  const list = ["a", "b", "c"];
  assert.equal(dropPosition(list, "x", 1), 1);
  assert.equal(dropPosition(list, "x", 3), 3);
  // Dragged down from above, the place shifts by the dragged channel itself.
  assert.equal(dropPosition(list, "a", 3), 2);
  assert.equal(dropPosition(list, "a", 1), 0);
  assert.equal(dropPosition(list, "c", 0), 0);
});

test("a drop into a group keeps the places of the channels that are shown among the favorites", () => {
  // "f" and "g" are favorites: the sidebar shows only a, b and c here.
  const whole = group("one", ["f", "a", "g", "b", "c"]);
  const shown = ["a", "b", "c"];
  const placed = (id, position) =>
    placeChannel([whole], id, "one", placeInGroup(whole, shown, id, position))[0].conversationIds;
  assert.deepEqual(placed("x", 0), ["f", "x", "a", "g", "b", "c"]);
  assert.deepEqual(placed("x", 1), ["f", "a", "g", "x", "b", "c"]);
  assert.deepEqual(placed("x", 3), ["f", "a", "g", "b", "c", "x"]);
  // Within the group, the place counts without the channel itself.
  assert.deepEqual(placed("c", 0), ["f", "c", "a", "g", "b"]);
  assert.deepEqual(placed("a", 1), ["f", "g", "b", "a", "c"]);
  assert.deepEqual(placed("a", 2), ["f", "g", "b", "c", "a"]);
  // With nothing shown, whatever comes in goes to the end; without favorites, the place is the one shown.
  assert.equal(placeInGroup(whole, [], "x", 0), 5);
  assert.equal(placeInGroup(group("two", shown), shown, "x", 2), 2);
});

test("the insertion line shows above the entry after the gap, and below the last entry for the gap at the end", () => {
  assert.equal(dropMark(0, 0, 3), "before");
  assert.equal(dropMark(2, 2, 3), "before");
  assert.equal(dropMark(2, 1, 3), undefined);
  assert.equal(dropMark(3, 2, 3), "after");
  assert.equal(dropMark(3, 1, 3), undefined);
  assert.equal(dropMark(null, 0, 3), undefined);
});

test("a group's name is required and holds at most 80 characters, counted as the server counts them", () => {
  assert.equal(channelGroupNameProblem(""), "required");
  assert.equal(channelGroupNameProblem("Release"), null);
  assert.equal(channelGroupNameProblem("x".repeat(80)), null);
  assert.equal(channelGroupNameProblem("x".repeat(81)), "too_long");
  // An emoji of two UTF-16 units is one character.
  assert.equal(channelGroupNameProblem("☕".repeat(80)), null);
  assert.equal(channelGroupNameProblem("😀".repeat(80)), null);
  assert.equal(channelGroupNameProblem("😀".repeat(81)), "too_long");
});

test("a change shows before the server answers; a new group waits for its ID", () => {
  const groups = [group("a", ["x"]), group("b", ["y"], true)];
  assert.deepEqual(expectedGroups(groups, { kind: "create", name: "c", conversationId: "x" }), groups);
  assert.deepEqual(expectedGroups(groups, { kind: "update", groupId: "a", name: "A", collapsed: true }), [
    { ...groups[0], name: "A", collapsed: true },
    groups[1],
  ]);
  assert.deepEqual(ids(expectedGroups(groups, { kind: "update", groupId: "a", position: 1 })), ["b", "a"]);
  assert.deepEqual(ids(expectedGroups(groups, { kind: "delete", groupId: "a" })), ["b"]);
  assert.deepEqual(
    expectedGroups(groups, { kind: "place", conversationId: "x", groupId: "b", position: 0 }).map(
      (entry) => entry.conversationIds,
    ),
    [[], ["x", "y"]],
  );
  assert.deepEqual(
    expectedGroups(groups, { kind: "release", conversationId: "y", groupId: "b" }).map(
      (entry) => entry.conversationIds,
    ),
    [["x"], []],
  );
});

test("the group the server created comes last, and the channel it took along leaves its group", () => {
  const groups = [group("a", ["x", "y"]), group("b", [])];
  const created = group("c", ["x"]);
  assert.deepEqual(withCreatedGroup(groups, created), [group("a", ["y"]), group("b", []), created]);
  // The event about it may have brought it already.
  assert.deepEqual(withCreatedGroup([...groups, created], created), [group("a", ["y"]), group("b", []), created]);
});
