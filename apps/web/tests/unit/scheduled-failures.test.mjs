import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { watchScheduledFailures } from "../../src/lib/queries/scheduled-failures.ts";

const LISTS = ["scheduled-messages"];
const SINCE = Date.parse("2030-03-05T00:00:00Z");

function listKey(spaceId) {
  return [...LISTS, spaceId];
}

function scheduled(id, state, sendAt = "2030-03-06T08:00:00Z") {
  return {
    id,
    conversationId: "c1",
    threadRootId: null,
    clientId: `k-${id}`,
    body: "Später",
    mentions: [],
    mentionsAll: false,
    attachments: [],
    sendAt,
    state,
    failure: state === "failed" ? "archived" : null,
    etag: '"1"',
    createdAt: "2030-03-05T12:00:00Z",
  };
}

function list(...items) {
  return { items, nextCursor: null };
}

// A client whose watcher records what it reports.
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const reported = [];
  const stop = watchScheduledFailures(client, LISTS, SINCE, (spaceId, failed) =>
    reported.push({ spaceId, ids: failed.map((entry) => entry.id) }),
  );
  return { client, reported, stop };
}

test("a message that turns from pending to failed is reported once, with its Space", () => {
  const { client, reported } = setup();
  client.setQueryData(listKey("a"), list(scheduled("x", "pending"), scheduled("y", "pending")));
  client.setQueryData(listKey("a"), list(scheduled("x", "failed"), scheduled("y", "pending")));
  client.setQueryData(listKey("a"), list(scheduled("x", "failed"), scheduled("y", "pending")));
  assert.deepEqual(reported, [{ spaceId: "a", ids: ["x"] }]);
});

test("each Space's list compares with its own previous state", () => {
  const { client, reported } = setup();
  client.setQueryData(listKey("a"), list(scheduled("x", "pending")));
  client.setQueryData(listKey("b"), list(scheduled("x", "failed", "2030-03-04T08:00:00Z")));
  client.setQueryData(listKey("a"), list(scheduled("x", "failed")));
  // b's first state: what was due before the tab opened is not news.
  assert.deepEqual(reported, [{ spaceId: "a", ids: ["x"] }]);
});

test("a fetched list counts like one written by hand", async () => {
  const { client, reported } = setup();
  client.setQueryData(listKey("a"), list(scheduled("x", "pending")));
  await client.fetchQuery({
    queryKey: listKey("a"),
    queryFn: async () => list(scheduled("x", "failed")),
  });
  assert.deepEqual(reported, [{ spaceId: "a", ids: ["x"] }]);
});

test("a list that was discarded compares its next state with the last one it had", () => {
  const { client, reported } = setup();
  client.setQueryData(listKey("a"), list(scheduled("x", "failed")));
  client.removeQueries({ queryKey: listKey("a") });
  client.setQueryData(listKey("a"), list(scheduled("x", "failed")));
  assert.deepEqual(reported, [{ spaceId: "a", ids: ["x"] }]);
});

test("other queries and stopped watchers report nothing", () => {
  const { client, reported, stop } = setup();
  client.setQueryData(["get", "/api/v1/spaces/{spaceId}/threads", { params: { path: { spaceId: "a" } } }], {
    items: [scheduled("x", "failed")],
  });
  stop();
  client.setQueryData(listKey("a"), list(scheduled("y", "pending")));
  client.setQueryData(listKey("a"), list(scheduled("y", "failed")));
  assert.deepEqual(reported, []);
});
