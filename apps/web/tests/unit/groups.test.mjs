import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  EMPTY_GROUP_DRAFT,
  groupCreate,
  groupDraft,
  groupDraftProblems,
  groupHandleProblem,
  groupsToldBy,
  groupUpdate,
  mentionedThroughGroups,
  withGroup,
  withMemberCount,
  withoutGroup,
} from "../../src/lib/groups.ts";

const group = (id, handle, memberCount = 0, belongs = false) => ({
  id,
  etag: '"1"',
  handle,
  name: handle,
  description: "",
  memberCount,
  belongs,
  createdBy: "m1",
  createdAt: "2030-03-05T12:00:00Z",
});

test("a handle follows the rules of a channel name, with the length of a handle", () => {
  assert.equal(groupHandleProblem(""), "required");
  assert.equal(groupHandleProblem("design-team"), null);
  assert.equal(groupHandleProblem("gestaltung-ü"), null);
  // `@channel` and `@here` address everybody.
  assert.equal(groupHandleProblem("channel"), "reserved");
  assert.equal(groupHandleProblem("here"), "reserved");
  assert.equal(groupHandleProblem("channels"), null);
  assert.equal(groupHandleProblem("Design"), "invalid");
  assert.equal(groupHandleProblem("---"), "invalid");
  assert.equal(groupHandleProblem("a".repeat(LIMITS.groupHandleLength)), null);
  assert.equal(groupHandleProblem("a".repeat(LIMITS.groupHandleLength + 1)), "too_long");
});

test("a new group needs handle and name; the description is optional", () => {
  assert.deepEqual(groupDraftProblems(EMPTY_GROUP_DRAFT), { handle: "required", name: "required", description: null });
  assert.deepEqual(groupDraftProblems({ handle: " design ", name: " Design ", description: "" }), {
    handle: null,
    name: null,
    description: null,
  });
  assert.equal(
    groupDraftProblems({ handle: "d", name: "D", description: "x".repeat(LIMITS.groupDescriptionLength + 1) })
      .description,
    "too_long",
  );
});

test("creating sends handle and name without whitespace at the edges, a description only with content", () => {
  assert.deepEqual(groupCreate({ handle: " design ", name: " Design ", description: " \n " }), {
    handle: "design",
    name: "Design",
  });
  assert.deepEqual(groupCreate({ handle: "design", name: "Design", description: "Alle, die gestalten" }), {
    handle: "design",
    name: "Design",
    description: "Alle, die gestalten",
  });
});

test("an update sends only what changed", () => {
  assert.deepEqual(groupUpdate({}), {});
  assert.deepEqual(groupUpdate({ name: " Neu " }), { name: "Neu" });
  assert.deepEqual(groupUpdate({ handle: "neu", description: "" }), { handle: "neu", description: "" });
  assert.deepEqual(groupDraft(group("g1", "design")), { handle: "design", name: "design", description: "" });
});

test("the list takes a new or renamed group at its place by handle, digits as numbers, and drops a deleted one", () => {
  const list = { items: [group("g1", "team-2"), group("g2", "team-10")], nextCursor: null };
  const handles = (next) => next.items.map((entry) => entry.handle);
  assert.deepEqual(handles(withGroup(list, group("g3", "alle"))), ["alle", "team-2", "team-10"]);
  assert.deepEqual(handles(withGroup(list, group("g2", "team-1"))), ["team-1", "team-2"]);
  assert.deepEqual(handles(withoutGroup(list, "g1")), ["team-10"]);
  assert.equal(withGroup(undefined, group("g3", "alle")), undefined);
  assert.equal(withMemberCount(list, "g1", 1)?.items[0]?.memberCount, 1);
  assert.equal(withMemberCount(list, "g1", -1)?.items[0]?.memberCount, 0);
});

test("a message mentions the person through a group they belong to, as far as the groups are known", () => {
  const groups = { items: [group("g1", "design", 3, true), group("g2", "backend", 4, false)], nextCursor: null };
  assert.equal(mentionedThroughGroups(groups, []), false);
  assert.equal(mentionedThroughGroups(undefined, []), false);
  assert.equal(mentionedThroughGroups(groups, [{ id: "g1" }]), true);
  assert.equal(mentionedThroughGroups(groups, [{ id: "g2" }]), false);
  assert.equal(mentionedThroughGroups(groups, [{ id: "g2" }, { id: "g1" }]), true);
  // A message names only groups that exist: one the list lacks is newer than the list.
  assert.equal(mentionedThroughGroups(groups, [{ id: "g9" }]), null);
  assert.equal(mentionedThroughGroups(groups, [{ id: "g2" }, { id: "g9" }]), null);
  assert.equal(mentionedThroughGroups(groups, [{ id: "g9" }, { id: "g1" }]), true);
  // Without the list, only the server knows.
  assert.equal(mentionedThroughGroups(undefined, [{ id: "g1" }]), null);
  // So it does while an event has marked the list as outdated: the person may have joined or left a group since.
  assert.equal(mentionedThroughGroups(groups, [{ id: "g1" }], true), null);
  assert.equal(mentionedThroughGroups(groups, [{ id: "g2" }], true), null);
  assert.equal(mentionedThroughGroups(groups, [], true), false);
});

test("an event that names no group leaves the groups to the text, unless a guest wrote it", () => {
  const g1 = "11111111-1111-4111-8111-111111111111";
  const g2 = "22222222-2222-4222-8222-222222222222";
  const body = `over to <@&${g1}>, <@&${g2}> and again <@&${g1}>`;
  const author = { guest: false };
  // What the message names itself counts as it is.
  assert.deepEqual(groupsToldBy({ body, groupMentions: [{ id: g1, handle: "crew" }], author }), [
    { id: g1, handle: "crew" },
  ]);
  // In a conversation with guests the event names none: the text does, each group once.
  assert.deepEqual(groupsToldBy({ body, groupMentions: [], author }), [{ id: g1 }, { id: g2 }]);
  assert.deepEqual(groupsToldBy({ body: "nobody in particular", groupMentions: [], author }), []);
  // A guest mentions no group: their token stays text and reaches nobody.
  assert.deepEqual(groupsToldBy({ body, groupMentions: [], author: { guest: true } }), []);
  // A pod of the previous release marks no guests: it has none.
  assert.deepEqual(groupsToldBy({ body, groupMentions: [], author: {} }), [{ id: g1 }, { id: g2 }]);
});
