import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  cacheStamp,
  fetchSettled,
  isObserved,
  noteChange,
  reloadAfterFetch,
  reloadUnder,
} from "../../src/lib/queries/changes.ts";

const KEY = ["get", "/list", { params: { path: { spaceId: "s" } } }];

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

// A response that only arrives when the test gives it.
function pending() {
  let answer = () => {};
  const promise = new Promise((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

// Lets everything run that is already queued.
function turn() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Shows the query like a view does; returns what hides it again.
function show(queryClient, queryFn, enabled = true) {
  const observer = new QueryObserver(queryClient, {
    queryKey: KEY,
    queryFn,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return observer.subscribe(() => {});
}

test("the stamp advances with every write, even with two in the same instant", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  const empty = cacheStamp(queryClient, KEY);
  queryClient.setQueryData(KEY, { n: 1 });
  const first = cacheStamp(queryClient, KEY);
  queryClient.setQueryData(KEY, { n: 2 });
  const second = cacheStamp(queryClient, KEY);
  assert.notEqual(first, empty);
  assert.notEqual(second, first);
  assert.equal(cacheStamp(queryClient, KEY), second, "without a write the stamp stays");
});

test("what arrives where nothing is cached yet advances the stamp without writing anything there", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  const empty = cacheStamp(queryClient, KEY);
  noteChange(queryClient, KEY);
  const once = cacheStamp(queryClient, KEY);
  noteChange(queryClient, KEY);
  const twice = cacheStamp(queryClient, KEY);
  assert.notEqual(once, empty);
  assert.notEqual(twice, once);
  assert.equal(queryClient.getQueryData(KEY), undefined);
  assert.equal(cacheStamp(queryClient, ["get", "/other"]), empty, "another key hears nothing of it");
});

test("a note that expired and counts from the start again does not equal the old one", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  noteChange(queryClient, KEY);
  const before = cacheStamp(queryClient, KEY);
  // After a long idle time the cache removes the note; the next one starts at one again.
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] === "heard" });
  t.mock.timers.setTime(400_000);
  noteChange(queryClient, KEY);
  assert.notEqual(cacheStamp(queryClient, KEY), before);
});

test("a query that was dropped and loaded fresh does not equal the old one", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 1 });
  const before = cacheStamp(queryClient, KEY);
  // Both times it is the first write; only its time tells them apart.
  queryClient.removeQueries({ queryKey: KEY, exact: true });
  t.mock.timers.setTime(2_000);
  queryClient.setQueryData(KEY, { n: 1 });
  assert.notEqual(cacheStamp(queryClient, KEY), before);
});

test("a query is shown only if someone keeps it enabled", () => {
  const queryClient = client();
  assert.equal(isObserved(queryClient, KEY), false);
  queryClient.setQueryData(KEY, { n: 0 });
  assert.equal(isObserved(queryClient, KEY), false);
  const hideDisabled = show(queryClient, () => ({ n: 1 }), false);
  assert.equal(isObserved(queryClient, KEY), false);
  const hide = show(queryClient, () => ({ n: 1 }));
  assert.equal(isObserved(queryClient, KEY), true);
  hide();
  hideDisabled();
  assert.equal(isObserved(queryClient, KEY), false);
});

test("a first fetch that nobody shows is awaited until it is there; afterwards it counts as stale", async () => {
  const queryClient = client();
  const response = pending();
  const loader = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => response.promise });
  let settled = false;
  const waiting = fetchSettled(queryClient, KEY).then(() => {
    settled = true;
  });
  // During the fetch something arrives that its response may not know about.
  reloadAfterFetch(queryClient, KEY);
  await turn();
  assert.equal(settled, false, "the fetch is still running");
  response.answer({ n: 1 });
  await loader;
  await waiting;
  await turn();
  const state = queryClient.getQueryState(KEY);
  assert.deepEqual(state?.data, { n: 1 });
  assert.equal(state?.fetchStatus, "idle");
  assert.equal(state?.isInvalidated, true);
});

test("after a failed fetch the query counts as stale too", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  let fail = () => {};
  const failing = new Promise((_resolve, reject) => {
    fail = reject;
  });
  const loader = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => failing, staleTime: 0 }).catch(() => {});
  reloadAfterFetch(queryClient, KEY);
  fail(new Error("the server does not respond"));
  await loader;
  await fetchSettled(queryClient, KEY);
  await turn();
  const state = queryClient.getQueryState(KEY);
  assert.equal(state?.status, "error");
  assert.equal(state?.isInvalidated, true);
});

test("if a second fetch replaces the first, the second counts", async () => {
  const queryClient = client();
  const responses = [];
  queryClient.setQueryData(KEY, { n: 0 });
  const hide = show(queryClient, () => {
    const response = pending();
    responses.push(response);
    return response.promise;
  });
  const first = queryClient.invalidateQueries({ queryKey: KEY, exact: true });
  await turn();
  let settled = false;
  const waiting = fetchSettled(queryClient, KEY).then(() => {
    settled = true;
  });
  const second = queryClient.invalidateQueries({ queryKey: KEY, exact: true });
  await turn();
  assert.equal(responses.length, 2);
  responses[0]?.answer({ n: 1 });
  await turn();
  assert.equal(settled, false, "the response of the replaced fetch does not count");
  responses[1]?.answer({ n: 2 });
  await waiting;
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
  await Promise.all([first, second]);
  hide();
});

test("where nothing is in flight, there is nothing to await and nothing to mark afterwards", async () => {
  const queryClient = client();
  await fetchSettled(queryClient, KEY);
  queryClient.setQueryData(KEY, { n: 0 });
  await fetchSettled(queryClient, KEY);
  reloadAfterFetch(queryClient, KEY);
  await turn();
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, false);
});

test("a canceled first fetch holds nobody up", async () => {
  const queryClient = client();
  const response = pending();
  queryClient.fetchQuery({ queryKey: KEY, queryFn: () => response.promise }).catch(() => {});
  const waiting = fetchSettled(queryClient, KEY);
  await queryClient.cancelQueries({ queryKey: KEY, exact: true });
  await waiting;
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "idle");
});

test("under a prefix, what nobody shows is dropped and what is visible reloads; a loader keeps its fetch", async () => {
  const queryClient = client();
  const people = (spaceId) => ["get", "/people", { params: { path: { spaceId } } }];
  const spaces = ["get", "/spaces"];
  let fetches = 0;
  const observer = new QueryObserver(queryClient, {
    queryKey: people("gezeigt"),
    queryFn: async () => {
      fetches += 1;
      return { n: fetches };
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
  const hide = observer.subscribe(() => {});
  await turn();
  queryClient.setQueryData(people("verborgen"), { n: 0 });
  queryClient.setQueryData(spaces, { n: 0 });
  const response = pending();
  const loader = queryClient.fetchQuery({ queryKey: people("geladen"), queryFn: () => response.promise });

  reloadUnder(queryClient, [["get", "/people"]]);
  await turn();
  assert.equal(fetches, 2, "what is visible reloads");
  assert.equal(queryClient.getQueryState(people("verborgen")), undefined, "what nobody shows is dropped");
  assert.deepEqual(queryClient.getQueryData(spaces), { n: 0 });
  assert.equal(queryClient.getQueryState(spaces)?.isInvalidated, false, "everything outside the prefix stays");
  response.answer({ n: 1 });
  assert.deepEqual(await loader, { n: 1 });
  await turn();
  assert.equal(
    queryClient.getQueryState(people("geladen"))?.isInvalidated,
    true,
    "after the loader's fetch it counts as stale",
  );
  hide();
});
