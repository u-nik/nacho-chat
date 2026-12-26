import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import {
  dueCount,
  markOf,
  marksByMessage,
  withMark,
  withoutMark,
  withoutSaved,
  withSaved,
  withSavedMessage,
} from "../../src/lib/saved.ts";

const ADA = { id: "m-ada", name: "Ada", avatarUrl: null, status: "active" };

function saved(id, overrides = {}) {
  return {
    message: {
      id,
      conversationId: "c1",
      seq: 1,
      author: ADA,
      body: `Text ${id}`,
      reactions: [],
      revision: 2,
      editedAt: null,
      deletedAt: null,
    },
    savedAt: "2030-03-05T12:00:00Z",
    remindAt: null,
    due: false,
    etag: '"1"',
    ...overrides,
  };
}

function pages(...items) {
  return {
    pages: items.map((entries, index) => ({
      items: entries,
      nextCursor: index < items.length - 1 ? `p${index}` : null,
    })),
    pageParams: [],
  };
}

const ids = (list) => list.pages.map((page) => page.items.map((entry) => entry.message.id));
const DUE = { remindAt: "2030-03-05T13:00:00Z", due: true };

test("the marks are looked up by message, and those that are due are counted", () => {
  const list = { items: [markOf(saved("n1")), markOf(saved("n2", DUE)), markOf(saved("n3", DUE))] };
  assert.equal(marksByMessage(list).get("n2"), list.items[1]);
  assert.equal(marksByMessage(list).get("n9"), undefined);
  assert.equal(dueCount(list), 2);
  assert.equal(dueCount({ items: [] }), 0);
});

test("an answer goes in place of the entry there is, or first; without the list there is nothing to write", () => {
  const list = { items: [markOf(saved("n1")), markOf(saved("n2"))] };
  const changed = withMark(list, saved("n2", { ...DUE, etag: '"2"' }));
  assert.deepEqual(changed.items[1], { messageId: "n2", conversationId: "c1", ...DUE, etag: '"2"' });
  assert.equal(changed.items[0], list.items[0]);
  assert.deepEqual(
    withMark(list, saved("n3")).items.map((mark) => mark.messageId),
    ["n3", "n1", "n2"],
  );
  assert.equal(withMark(undefined, saved("n1")), undefined);

  assert.deepEqual(
    withoutMark(list, "n1").items.map((mark) => mark.messageId),
    ["n2"],
  );
  assert.equal(withoutMark(list, "n9"), list);
  assert.equal(withoutMark(undefined, "n1"), undefined);
});

test("in the view an entry is replaced on its page; what is due loses one with a new time", () => {
  const list = pages([saved("n1", DUE), saved("n2", DUE)], [saved("n3", DUE)]);
  const later = saved("n3", { remindAt: "2030-03-06T08:00:00Z", etag: '"2"' });
  assert.equal(withSaved(list, later, false).pages[1].items[0], later);
  assert.deepEqual(ids(withSaved(list, later, true)), [["n1", "n2"], []]);
  // An entry it does not hold comes by loading again.
  assert.equal(withSaved(list, saved("n9"), false), list);
  assert.equal(withSaved(undefined, later, false), undefined);

  assert.deepEqual(ids(withoutSaved(list, "n2")), [["n1"], ["n3"]]);
  assert.equal(withoutSaved(list, "n9"), list);
});

test("the view shows a message as it is now; with a deleted one its entry goes", () => {
  const list = pages([saved("n1", DUE), saved("n2")]);
  const { message } = saved("n1");
  const edited = withSavedMessage(list, { ...message, body: "Neu", revision: 3 });
  assert.equal(edited.pages[0].items[0].message.body, "Neu");
  assert.equal(edited.pages[0].items[0].due, true);
  // An older state does not overwrite a newer one.
  assert.equal(withSavedMessage(edited, message).pages[0].items[0].message.body, "Neu");
  assert.deepEqual(
    ids(withSavedMessage(list, { ...message, body: "", revision: 3, deletedAt: "2030-03-05T12:40:00Z" })),
    [["n2"]],
  );
  assert.equal(withSavedMessage(list, { ...message, id: "n9" }), list);
});

test("a change in one Space reloads the lists of that Space, whatever they show, and no other", async () => {
  // The keys as openapi-react-query builds them (savedQueries.list, savedKeys.listsOf).
  const path = "/api/v1/spaces/{spaceId}/saved-messages";
  const key = (spaceId, query) => ["get", path, { params: { path: { spaceId }, query } }];
  const queryClient = new QueryClient();
  for (const queryKey of [key("s1", {}), key("s1", { due: true }), key("s2", {})]) {
    queryClient.setQueryData(queryKey, pages([saved("n1")]));
  }
  await queryClient.invalidateQueries({ queryKey: ["get", path, { params: { path: { spaceId: "s1" } } }] });
  const stale = (queryKey) => queryClient.getQueryState(queryKey).isInvalidated;
  assert.deepEqual([key("s1", {}), key("s1", { due: true }), key("s2", {})].map(stale), [true, true, false]);
});
