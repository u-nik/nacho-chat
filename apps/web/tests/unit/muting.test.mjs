import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { watchMuting } from "../../src/lib/queries/muting.ts";

const LISTS = ["get", "/api/v1/spaces/{spaceId}/conversations"];
const COUNTS = ["get", "/api/v1/account/unread"];

function listKey(spaceId) {
  return [...LISTS, { params: { path: { spaceId } } }];
}

function list(levels) {
  return {
    items: Object.entries(levels).map(([id, notificationLevel]) => ({ id, membership: { notificationLevel } })),
  };
}

// A client with counters that counts how often they were asked to reload since the last look.
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  watchMuting(client, LISTS, COUNTS);
  client.setQueryData(COUNTS, { spaces: [] });
  return {
    client,
    async invalidated() {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const stale = client.getQueryState(COUNTS)?.isInvalidated ?? false;
      client.setQueryData(COUNTS, { spaces: [] });
      return stale;
    },
  };
}

test("the first list of a Space does not reload the counters", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "muted", y: "all" }));
  assert.equal(await invalidated(), false);
});

test("if a conversation is muted or unmuted, the counters reload", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "mentions", y: "all" }));
  await invalidated();
  client.setQueryData(listKey("a"), list({ x: "muted", y: "all" }));
  assert.equal(await invalidated(), true);
  client.setQueryData(listKey("a"), list({ x: "mentions", y: "all" }));
  assert.equal(await invalidated(), true);
});

test("a switch between the levels all and mentions changes no count", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "mentions" }));
  await invalidated();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  assert.equal(await invalidated(), false);
});

test("a newly added conversation does not count as a switch", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  await invalidated();
  client.setQueryData(listKey("a"), list({ x: "all", y: "muted" }));
  assert.equal(await invalidated(), false);
});

test("a discarded list compares its next state with what it showed last", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  await invalidated();
  client.removeQueries({ queryKey: listKey("a"), exact: true });
  client.setQueryData(listKey("a"), list({ x: "muted" }));
  assert.equal(await invalidated(), true);
});

test("each Space compares only with its own list", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  client.setQueryData(listKey("b"), list({ x: "muted" }));
  assert.equal(await invalidated(), false);
});

test("other queries do not count, even if something like muting changes there", async () => {
  const { client, invalidated } = setup();
  const other = ["get", "/api/v1/spaces"];
  client.setQueryData(other, list({ x: "all" }));
  await invalidated();
  client.setQueryData(other, list({ x: "muted" }));
  assert.equal(await invalidated(), false);
});

test("a fetch of the list counts too, not only a manual write", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  await invalidated();
  await client.fetchQuery({ queryKey: listKey("a"), queryFn: () => list({ x: "muted" }), staleTime: 0 });
  assert.equal(await invalidated(), true);
});

test("whoever watches learns in which list something was muted", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const changed = [];
  watchMuting(client, LISTS, COUNTS, (key) => changed.push(key));
  client.setQueryData(listKey("a"), list({ x: "all" }));
  client.setQueryData(listKey("b"), list({ x: "all" }));
  client.setQueryData(listKey("b"), list({ x: "muted" }));
  assert.deepEqual(changed, [listKey("b")]);
});
