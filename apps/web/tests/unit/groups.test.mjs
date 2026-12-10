import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  EMPTY_GROUP_DRAFT,
  groupCreate,
  groupDraft,
  groupDraftProblems,
  groupHandleProblem,
  groupUpdate,
  withGroup,
  withMemberCount,
  withoutGroup,
} from "../../src/lib/groups.ts";

const group = (id, handle, memberCount = 0) => ({
  id,
  etag: '"1"',
  handle,
  name: handle,
  description: "",
  memberCount,
  createdBy: "m1",
  createdAt: "2030-03-05T12:00:00Z",
});

test("a handle follows the rules of a channel name, with the length of a handle", () => {
  assert.equal(groupHandleProblem(""), "required");
  assert.equal(groupHandleProblem("design-team"), null);
  assert.equal(groupHandleProblem("gestaltung-ü"), null);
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
