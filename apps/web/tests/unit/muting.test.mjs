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

// Ein Client mit Zählern, der zählt, wie oft sie seit dem letzten Blick neu laden sollten.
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

test("die erste Liste eines Space lädt die Zähler nicht neu", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "muted", y: "all" }));
  assert.equal(await invalidated(), false);
});

test("wird eine Konversation stumm oder wieder laut, laden die Zähler neu", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "mentions", y: "all" }));
  await invalidated();
  client.setQueryData(listKey("a"), list({ x: "muted", y: "all" }));
  assert.equal(await invalidated(), true);
  client.setQueryData(listKey("a"), list({ x: "mentions", y: "all" }));
  assert.equal(await invalidated(), true);
});

test("ein Wechsel zwischen „Alles“ und „Nur Mentions“ ändert keine Zahl", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "mentions" }));
  await invalidated();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  assert.equal(await invalidated(), false);
});

test("eine Konversation, die neu dazukommt, zählt nicht als Wechsel", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  await invalidated();
  client.setQueryData(listKey("a"), list({ x: "all", y: "muted" }));
  assert.equal(await invalidated(), false);
});

test("eine verworfene Liste vergleicht beim nächsten Stand mit dem, was sie zuletzt zeigte", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  await invalidated();
  client.removeQueries({ queryKey: listKey("a"), exact: true });
  client.setQueryData(listKey("a"), list({ x: "muted" }));
  assert.equal(await invalidated(), true);
});

test("jeder Space vergleicht nur mit seiner eigenen Liste", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  client.setQueryData(listKey("b"), list({ x: "muted" }));
  assert.equal(await invalidated(), false);
});

test("andere Abfragen zählen nicht, auch wenn sich dort etwas wie eine Stummschaltung ändert", async () => {
  const { client, invalidated } = setup();
  const other = ["get", "/api/v1/spaces"];
  client.setQueryData(other, list({ x: "all" }));
  await invalidated();
  client.setQueryData(other, list({ x: "muted" }));
  assert.equal(await invalidated(), false);
});

test("auch ein Abruf der Liste zählt, nicht nur ein Eintrag von Hand", async () => {
  const { client, invalidated } = setup();
  client.setQueryData(listKey("a"), list({ x: "all" }));
  await invalidated();
  await client.fetchQuery({ queryKey: listKey("a"), queryFn: () => list({ x: "muted" }), staleTime: 0 });
  assert.equal(await invalidated(), true);
});
