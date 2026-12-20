import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  adoptCancellingRead,
  adoptResponse,
  cacheStamp,
  fetchSettled,
  isObserved,
  noteChange,
  reloadAfterFetch,
  reloadLaterUnder,
  reloadShownOrDrop,
  reloadUnder,
  trimUnlessShown,
  writeKeepingStale,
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

test("whoever shows a query reloads it after the fetch in flight, unless the caller reloads it later itself", async () => {
  for (const later of [false, true]) {
    const queryClient = client();
    const responses = [];
    const hide = show(queryClient, () => {
      const response = pending();
      responses.push(response);
      return response.promise;
    });
    await turn();
    assert.equal(responses.length, 1);
    reloadAfterFetch(queryClient, KEY, { later });
    responses[0]?.answer({ n: 1 });
    await turn();
    // A reload at once would fetch alongside the caller's own a moment later (members.changed spreads it out).
    assert.equal(responses.length, later ? 1 : 2, later ? "only marked" : "reloaded at once");
    if (later) {
      assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
    }
    responses[1]?.answer({ n: 2 });
    await turn();
    hide();
  }
});

// Shows the query and hands every request to the test, unanswered.
function showAnsweringLater(queryClient) {
  const responses = [];
  const hide = show(queryClient, () => {
    const response = pending();
    responses.push(response);
    return response.promise;
  });
  return { responses, hide };
}

// What reloadLaterUnder leaves for later, to be run when the test says so.
function deferred() {
  const reloads = [];
  return {
    later: (reload) => {
      reloads.push(reload);
    },
    run: () => {
      for (const reload of reloads.splice(0)) {
        reload();
      }
    },
  };
}

const PREFIX = KEY.slice(0, 2);

test("what is loaded under a prefix counts as stale at once and reloads where it is shown, once, only later", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const { responses, hide } = showAnsweringLater(queryClient);
  await turn();
  assert.equal(responses.length, 0, "the data counts as fresh");
  const delay = deferred();
  reloadLaterUnder(queryClient, PREFIX, delay.later);
  await turn();
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
  assert.equal(responses.length, 0, "nothing reloads before the delay is over");
  delay.run();
  await turn();
  assert.equal(responses.length, 1);
  responses[0]?.answer({ n: 1 });
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 1 });
  assert.equal(responses.length, 1);
  hide();
});

test("what loaded under a prefix after the event is not loaded a second time when the delay is over", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const delay = deferred();
  reloadLaterUnder(queryClient, PREFIX, delay.later);
  // A view shows it within the delay: as it is stale, it loads at once.
  const { responses, hide } = showAnsweringLater(queryClient);
  await turn();
  assert.equal(responses.length, 1);
  responses[0]?.answer({ n: 1 });
  await turn();
  delay.run();
  await turn();
  assert.equal(responses.length, 1);
  hide();
});

test("a first fetch in flight under a prefix is followed by a reload of its own, even if the delay ends before it", async () => {
  for (const delayEndsFirst of [true, false]) {
    const queryClient = client();
    const { responses, hide } = showAnsweringLater(queryClient);
    await turn();
    assert.equal(responses.length, 1);
    const delay = deferred();
    reloadLaterUnder(queryClient, PREFIX, delay.later);
    // A refetch would only join a first fetch: its answer, from before, would stay.
    if (delayEndsFirst) {
      delay.run();
      await turn();
    }
    responses[0]?.answer({ n: 1 });
    await turn();
    assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
    if (!delayEndsFirst) {
      assert.equal(responses.length, 1, "the fetch that ends does not reload at once");
      delay.run();
      await turn();
    }
    assert.equal(responses.length, 2, delayEndsFirst ? "the delay ended first" : "the fetch ended first");
    responses[1]?.answer({ n: 2 });
    await turn();
    assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
    hide();
  }
});

test("under a prefix, what nobody shows is only marked; what failed and what lies elsewhere is left alone", async () => {
  const queryClient = client();
  const failed = [...PREFIX, { params: { path: { spaceId: "failed" } } }];
  const elsewhere = ["get", "/other"];
  queryClient.setQueryData(KEY, { n: 0 });
  queryClient.setQueryData(elsewhere, { n: 0 });
  let fetches = 0;
  const count = () => {
    fetches += 1;
    return Promise.reject(new Error("forbidden"));
  };
  await queryClient.fetchQuery({ queryKey: failed, queryFn: count }).catch(() => {});
  // A view shows the failure without asking again (useCreator, retryOnMount: false).
  const unsubscribe = new QueryObserver(queryClient, {
    queryKey: failed,
    queryFn: count,
    retryOnMount: false,
    staleTime: Number.POSITIVE_INFINITY,
  }).subscribe(() => {});
  const delay = deferred();
  reloadLaterUnder(queryClient, PREFIX, delay.later);
  delay.run();
  await turn();
  assert.equal(fetches, 1, "the failed lookup is the caller's to repeat");
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "idle", "nobody shows it");
  assert.equal(queryClient.getQueryState(elsewhere)?.isInvalidated, false);
  unsubscribe();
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

// Shows the query through a request that ends with its last view, as the API client's requests do: reading the signal
// is what makes it so.
function showThroughRequest(queryClient, respond, staleTime = Number.POSITIVE_INFINITY) {
  const observer = new QueryObserver(queryClient, {
    queryKey: KEY,
    queryFn: ({ signal }) => (signal.aborted ? Promise.reject(new Error("aborted")) : respond()),
    staleTime,
  });
  return observer.subscribe(() => {});
}

test("what is not kept out of date goes at once if nobody shows it", () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  reloadShownOrDrop(queryClient, KEY);
  assert.equal(queryClient.getQueryState(KEY), undefined);
  // Where nothing is cached, there is nothing to do.
  reloadShownOrDrop(queryClient, KEY);
  assert.equal(queryClient.getQueryState(KEY), undefined);
});

test("whoever shows what is not kept out of date reloads it", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  let calls = 0;
  const hide = show(queryClient, () => {
    calls += 1;
    return Promise.resolve({ n: calls });
  });
  await turn();
  assert.equal(calls, 0, "what is cached is shown as it is");
  reloadShownOrDrop(queryClient, KEY);
  await turn();
  await turn();
  assert.equal(calls, 1);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 1 });
  hide();
});

test("a reload that ends because its view closed leaves nothing from before behind", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const response = pending();
  const hide = showThroughRequest(queryClient, () => response.promise);
  reloadShownOrDrop(queryClient, KEY);
  await turn();
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "fetching");
  hide();
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined, "the data from before the change is gone");
});

test("a first fetch that someone shows is followed by a second one when something arrived during it", async () => {
  const queryClient = client();
  const first = pending();
  let calls = 0;
  const hide = show(queryClient, () => {
    calls += 1;
    return calls === 1 ? first.promise : Promise.resolve({ n: 2 });
  });
  // A first fetch cannot be replaced: invalidating it now would be lost with its response.
  reloadShownOrDrop(queryClient, KEY);
  await turn();
  assert.equal(calls, 1, "the fetch in flight is not started again");
  first.answer({ n: 1 });
  await turn();
  await fetchSettled(queryClient, KEY);
  await turn();
  assert.equal(calls, 2);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
  hide();
});

test("if nobody shows the query any more when its fetch ends, it is dropped instead of kept stale", async () => {
  const queryClient = client();
  const response = pending();
  const hide = show(queryClient, () => response.promise);
  reloadShownOrDrop(queryClient, KEY);
  hide();
  response.answer({ n: 1 });
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined);
});

test("a refresh in flight that ends because its view closed leaves no old data behind either", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const response = pending();
  // What is cached is old enough to be asked for again when it appears.
  const hide = showThroughRequest(queryClient, () => response.promise, 0);
  await turn();
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "fetching");
  reloadShownOrDrop(queryClient, KEY);
  hide();
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined, "the data from before the change is gone");
});

test("the reload that follows a fetch in flight leaves nothing behind either if its view closes", async () => {
  const queryClient = client();
  const first = pending();
  const second = pending();
  let calls = 0;
  const hide = showThroughRequest(queryClient, () => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  });
  reloadShownOrDrop(queryClient, KEY);
  first.answer({ n: 1 });
  await turn();
  await turn();
  assert.equal(calls, 2, "the answer from before the change is asked for again");
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 1 });
  hide();
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined, "the answer from before the change is gone");
});

test("a refetch in flight is awaited like a first fetch: its answer may be from before", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const first = pending();
  let calls = 0;
  // What is cached is old enough to be asked for again when it appears.
  const hide = showThroughRequest(
    queryClient,
    () => {
      calls += 1;
      return calls === 1 ? first.promise : Promise.resolve({ n: 2 });
    },
    0,
  );
  await turn();
  reloadShownOrDrop(queryClient, KEY);
  await turn();
  assert.equal(calls, 1, "the refetch in flight is neither given up nor joined");
  first.answer({ n: 1 });
  await turn();
  await turn();
  assert.equal(calls, 2);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, false);
  hide();
});

test("several changes during one fetch are followed by one reload", async () => {
  const queryClient = client();
  const first = pending();
  const second = pending();
  let calls = 0;
  const hide = showThroughRequest(queryClient, () => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  });
  reloadShownOrDrop(queryClient, KEY);
  reloadShownOrDrop(queryClient, KEY);
  reloadShownOrDrop(queryClient, KEY);
  first.answer({ n: 1 });
  await turn();
  await turn();
  assert.equal(calls, 2, "none of them gives up the reload another one started");
  second.answer({ n: 2 });
  await turn();
  await turn();
  assert.equal(calls, 2);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
  hide();
});

test("where a refetch may hang, it is given up for a new one at once; a first fetch is awaited all the same", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const responses = [];
  const respond = () => {
    const response = pending();
    responses.push(response);
    return response.promise;
  };
  const hide = showThroughRequest(queryClient, respond, 0);
  await turn();
  assert.equal(responses.length, 1);
  reloadShownOrDrop(queryClient, KEY, { replace: true });
  await turn();
  assert.equal(responses.length, 2, "the new request does not wait for the one that hangs");
  responses[1]?.answer({ n: 2 });
  await turn();
  await turn();
  responses[0]?.answer({ n: 1 });
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 }, "the answer of the request given up does not count");
  hide();
  await turn();
  await turn();

  const fresh = client();
  const calls = [];
  const hideFresh = showThroughRequest(fresh, () => {
    const response = pending();
    calls.push(response);
    return response.promise;
  });
  reloadShownOrDrop(fresh, KEY, { replace: true });
  await turn();
  assert.equal(calls.length, 1, "a first fetch cannot be replaced");
  calls[0]?.answer({ n: 1 });
  await turn();
  await turn();
  assert.equal(calls.length, 2);
  calls[1]?.answer({ n: 2 });
  await turn();
  await turn();
  assert.deepEqual(fresh.getQueryData(KEY), { n: 2 });
  hideFresh();
});

test("a reload given up for a new one leaves nothing behind either if its view closes", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const hide = showThroughRequest(queryClient, () => pending().promise, 0);
  await turn();
  reloadShownOrDrop(queryClient, KEY, { replace: true });
  await turn();
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "fetching");
  hide();
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined);
});

test("what a loader fetches while nobody shows it is left to it and goes after the answer", async () => {
  const queryClient = client();
  const response = pending();
  const loading = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => response.promise, staleTime: 0 });
  await turn();
  reloadShownOrDrop(queryClient, KEY);
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "fetching", "the fetch is not taken from the loader");
  response.answer({ n: 1 });
  assert.deepEqual(await loading, { n: 1 });
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined);

  // Likewise where a refetch would be given up for a new one: nobody is there to ask again.
  queryClient.setQueryData(KEY, { n: 0 });
  const again = pending();
  const reloading = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => again.promise, staleTime: 0 });
  await turn();
  reloadShownOrDrop(queryClient, KEY, { replace: true });
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "fetching", "the fetch is not taken from the loader");
  again.answer({ n: 2 });
  assert.deepEqual(await reloading, { n: 2 });
  await turn();
  await turn();
  assert.equal(queryClient.getQueryState(KEY), undefined);
});

test("a view that closes and opens again at once keeps what it reloads", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  const responses = [];
  const respond = () => {
    const response = pending();
    responses.push(response);
    return response.promise;
  };
  const hide = showThroughRequest(queryClient, respond);
  reloadShownOrDrop(queryClient, KEY);
  await turn();
  hide();
  const hideAgain = showThroughRequest(queryClient, respond, 0);
  await turn();
  await turn();
  assert.notEqual(queryClient.getQueryState(KEY), undefined, "what somebody shows is not dropped");
  responses.at(-1)?.answer({ n: 1 });
  await turn();
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 1 });
  hideAgain();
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

test("what a change returned goes into the cache and stays there if nothing else arrived", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { tone: "none" });
  const stamp = cacheStamp(queryClient, KEY);
  adoptResponse(queryClient, KEY, { tone: "dark" }, stamp);
  await turn();
  const state = queryClient.getQueryState(KEY);
  assert.deepEqual(state?.data, { tone: "dark" });
  assert.equal(state?.isInvalidated, false);
});

test("a read that started before the change and lands after it does not keep the older state", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { tone: "none" });
  const reads = [];
  const hide = show(queryClient, () => {
    const response = pending();
    reads.push(response);
    return response.promise;
  });
  const reading = queryClient.invalidateQueries({ queryKey: KEY, exact: true });
  await turn();
  const stamp = cacheStamp(queryClient, KEY);
  adoptResponse(queryClient, KEY, { tone: "dark" }, stamp);
  assert.deepEqual(queryClient.getQueryData(KEY), { tone: "dark" });
  // The read was answered before the change was saved.
  reads[0]?.answer({ tone: "none" });
  await reading;
  await turn();
  assert.equal(reads.length, 2, "the query reloads after the older read");
  reads[1]?.answer({ tone: "dark" });
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { tone: "dark" });
  hide();
});

test("a state that arrived while the change was on its way is reloaded, not overwritten for good", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { tone: "none" });
  const reads = [];
  const hide = show(queryClient, () => {
    const response = pending();
    reads.push(response);
    return response.promise;
  });
  const stamp = cacheStamp(queryClient, KEY);
  // A reload after a reconnect brings what another device saved after this change.
  queryClient.setQueryData(KEY, { tone: "light" });
  adoptResponse(queryClient, KEY, { tone: "dark" }, stamp);
  await turn();
  assert.equal(reads.length, 1, "the query reloads");
  reads[0]?.answer({ tone: "light" });
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { tone: "light" });
  hide();
});

test("a read that started after the change went out keeps running and is followed by a reload", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { tone: "none" });
  const reads = [];
  const hide = show(queryClient, () => {
    const response = pending();
    reads.push(response);
    return response.promise;
  });
  const stamp = cacheStamp(queryClient, KEY);
  // A reload after a reconnect: one read has landed, a second is still under way when the response arrives.
  queryClient.setQueryData(KEY, { tone: "light" });
  const reading = queryClient.invalidateQueries({ queryKey: KEY, exact: true });
  await turn();
  assert.equal(reads.length, 1);
  adoptResponse(queryClient, KEY, { tone: "dark" }, stamp);
  await turn();
  assert.equal(reads.length, 1, "the read under way is not replaced");
  reads[0]?.answer({ tone: "none" });
  await reading;
  await turn();
  assert.equal(reads.length, 2, "the query reloads after it");
  reads[1]?.answer({ tone: "dark" });
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { tone: "dark" });
  hide();
});

// Keeps the last entry of a list; a list of one is all there is to keep.
function lastOnly(list) {
  return list.n.length <= 1 ? list : { n: list.n.slice(-1) };
}

test("a query nobody shows keeps what the trim leaves of it; one that is shown stays whole", async () => {
  const queryClient = client();
  const hide = show(queryClient, () => ({ n: [1, 2, 3] }));
  await turn();
  await trimUnlessShown(queryClient, KEY, lastOnly);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [1, 2, 3] });
  await trimUnlessShown(queryClient, KEY, () => null);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [1, 2, 3] });

  hide();
  await trimUnlessShown(queryClient, KEY, lastOnly);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [3] });
  // Nothing more to trim: the data stays the same object, and the stamp does not move.
  const kept = queryClient.getQueryData(KEY);
  const stamp = cacheStamp(queryClient, KEY);
  await trimUnlessShown(queryClient, KEY, lastOnly);
  assert.equal(queryClient.getQueryData(KEY), kept);
  assert.equal(cacheStamp(queryClient, KEY), stamp);
});

test("a query nobody shows goes if nothing of it is of use; where nothing is, nothing happens", async () => {
  const queryClient = client();
  await trimUnlessShown(queryClient, KEY, lastOnly);
  await trimUnlessShown(queryClient, KEY, () => null);
  assert.equal(queryClient.getQueryState(KEY), undefined);
  queryClient.setQueryData(KEY, { n: [1, 2] });
  await trimUnlessShown(queryClient, KEY, () => null);
  assert.equal(queryClient.getQueryState(KEY), undefined);
});

test("a query that was to reload keeps that mark when it is trimmed", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: [1, 2] });
  await queryClient.invalidateQueries({ queryKey: KEY, exact: true, refetchType: "none" });
  await trimUnlessShown(queryClient, KEY, lastOnly);
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [2] });
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
});

test("a fetch under way for a query nobody shows ends before the query is trimmed", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: [1] });
  // A loader reloads the query for a view that does not come: its response brings everything again.
  const response = pending();
  const loader = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => response.promise, staleTime: 0 });
  await turn();
  const trimmed = trimUnlessShown(queryClient, KEY, lastOnly);
  await turn();
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [1] });
  response.answer({ n: [1, 2, 3] });
  await loader;
  await trimmed;
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [3] });
});

test("a view that shows the query again before the trim keeps it whole", async () => {
  const queryClient = client();
  const hide = show(queryClient, () => ({ n: [1, 2, 3] }));
  await turn();
  // A view goes and its successor comes in the same moment (another link into the same conversation).
  hide();
  const trimmed = trimUnlessShown(queryClient, KEY, () => null);
  const hideAgain = show(queryClient, () => ({ n: [1, 2, 3] }));
  await trimmed;
  assert.deepEqual(queryClient.getQueryData(KEY), { n: [1, 2, 3] });
  hideAgain();
});

test("a write by hand keeps the stale mark of a reload that is still pending, and sets none where there was none", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  writeKeepingStale(queryClient, KEY, () => queryClient.setQueryData(KEY, { n: 1 }));
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, false);
  await queryClient.invalidateQueries({ queryKey: KEY, exact: true, refetchType: "none" });
  writeKeepingStale(queryClient, KEY, () => queryClient.setQueryData(KEY, { n: 2 }));
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, true);
  // Without it, the write alone would have taken the mark away.
  queryClient.setQueryData(KEY, { n: 3 });
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, false);
});

test("the record a change returned is not overwritten by a read that started before it", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { version: 1 });
  const read = pending();
  const fetching = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => read.promise, staleTime: 0 }).catch(() => {});
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "fetching");
  const adopted = adoptCancellingRead(queryClient, KEY, { version: 2 });
  read.answer({ version: 1 });
  await Promise.all([fetching, adopted]);
  assert.deepEqual(queryClient.getQueryData(KEY), { version: 2 });
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "idle");
});

test("nor by a read that answered just before the change returned and is still being written", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { version: 1 });
  const read = pending();
  const fetching = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => read.promise, staleTime: 0 }).catch(() => {});
  // The read's answer is in and past its retryer, which a cancel no longer stops; the cache writes it a microtask later.
  read.answer({ version: 1 });
  await Promise.resolve();
  await adoptCancellingRead(queryClient, KEY, { version: 2 });
  await fetching;
  assert.deepEqual(queryClient.getQueryData(KEY), { version: 2 });
});
