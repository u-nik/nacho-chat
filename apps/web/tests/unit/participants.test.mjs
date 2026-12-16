import assert from "node:assert/strict";
import test from "node:test";
import { DIRECT_OTHERS_MAX, LIMITS } from "../../src/constants/limits.ts";
import { directChoiceLock, isDirectSelection, offeredMembers, toggleSelected } from "../../src/lib/participants.ts";

const member = (id, name = id) => ({ id, name });

test("select and deselect; above the maximum nobody is added", () => {
  const ids = (list) => list.map((entry) => entry.id);
  assert.deepEqual(ids(toggleSelected([], member("m2"), 2)), ["m2"]);
  assert.deepEqual(ids(toggleSelected([member("m2")], member("m5"), 2)), ["m2", "m5"]);
  assert.deepEqual(ids(toggleSelected([member("m2"), member("m5")], member("m3"), 2)), ["m2", "m5"]);
  assert.deepEqual(ids(toggleSelected([member("m2"), member("m5")], member("m2"), 2)), ["m5"]);
  // Deselection goes by ID, even if the member has been renamed in the meantime.
  assert.deepEqual(ids(toggleSelected([member("m2", "Grace")], member("m2", "Grace Hopper"), 2)), []);
});

test("the input stays unchanged", () => {
  const selected = [member("m2")];
  toggleSelected(selected, member("m5"), 2);
  toggleSelected(selected, member("m2"), 2);
  assert.deepEqual(selected, [member("m2")]);
});

test("whoever was found is offered, except oneself and those already selected", () => {
  const found = [member("m1"), member("m2"), member("m3"), member("m5")];
  assert.deepEqual(
    offeredMembers(found, "m1", [member("m3")]).map((entry) => entry.id),
    ["m2", "m5"],
  );
  assert.deepEqual(offeredMembers(found, "m9", []).length, 4);
  assert.deepEqual(offeredMembers([], "m1", [member("m2")]), []);
});

test("a direct message has, including oneself, at most as many participants as in the contract", () => {
  assert.equal(DIRECT_OTHERS_MAX, LIMITS.directConversationMembers - 1);
  assert.equal(isDirectSelection([], DIRECT_OTHERS_MAX), false);
  assert.equal(isDirectSelection(["m2"], DIRECT_OTHERS_MAX), true);
  const most = Array.from({ length: DIRECT_OTHERS_MAX }, (_, index) => `m${index}`);
  assert.equal(isDirectSelection(most, DIRECT_OTHERS_MAX), true);
  assert.equal(isDirectSelection([...most, "mx"], DIRECT_OTHERS_MAX), false);
});

test("a group may include the person themselves; whoever is in it already is not offered", () => {
  const found = [{ id: "self" }, { id: "a" }, { id: "b" }];
  assert.deepEqual(
    offeredMembers(found, null, [], ["b"]).map((member) => member.id),
    ["self", "a"],
  );
});

test("somebody of another space is written to one to one, never in a group", () => {
  const ada = { id: "m-ada", kind: "person" };
  const ben = { id: "m-ben" };
  const eve = { id: "m-eve", kind: "external" };
  // Nobody chosen yet: anybody can be chosen.
  assert.equal(directChoiceLock(eve, []), null);
  assert.equal(directChoiceLock(ada, []), null);
  // Somebody of this space chosen: nobody of another space joins.
  assert.equal(directChoiceLock(eve, [ada]), "external");
  assert.equal(directChoiceLock(ben, [ada]), null);
  // Somebody of another space chosen: nobody joins them.
  assert.equal(directChoiceLock(ada, [eve]), "withExternal");
  assert.equal(directChoiceLock({ id: "m-fay", kind: "external" }, [eve]), "external");
  // Whoever is chosen can always be deselected.
  assert.equal(directChoiceLock(eve, [eve]), null);
  assert.equal(directChoiceLock(ada, [ada, eve]), null);
});
