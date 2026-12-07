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

// Eine Antwort, die erst kommt, wenn der Test sie gibt.
function pending() {
  let answer = () => {};
  const promise = new Promise((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

// Lässt alles laufen, was schon ansteht.
function turn() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Zeigt die Abfrage wie eine Ansicht; gibt zurück, womit sie wieder verschwindet.
function show(queryClient, queryFn, enabled = true) {
  const observer = new QueryObserver(queryClient, {
    queryKey: KEY,
    queryFn,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return observer.subscribe(() => {});
}

test("der Stand rückt mit jedem Eintrag vor, auch mit zweien im selben Augenblick", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  const empty = cacheStamp(queryClient, KEY);
  queryClient.setQueryData(KEY, { n: 1 });
  const first = cacheStamp(queryClient, KEY);
  queryClient.setQueryData(KEY, { n: 2 });
  const second = cacheStamp(queryClient, KEY);
  assert.notEqual(first, empty);
  assert.notEqual(second, first);
  assert.equal(cacheStamp(queryClient, KEY), second, "ohne Eintrag bleibt der Stand");
});

test("was eintrifft, wo noch nichts liegt, rückt den Stand vor, ohne dort etwas einzutragen", (t) => {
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
  assert.equal(cacheStamp(queryClient, ["get", "/other"]), empty, "ein anderer Schlüssel hört davon nichts");
});

test("ein Vermerk, der verfallen ist und von vorn zählt, gleicht dem alten nicht", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  noteChange(queryClient, KEY);
  const before = cacheStamp(queryClient, KEY);
  // Nach langer Ruhe räumt der Cache den Vermerk weg; der nächste beginnt wieder bei eins.
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] === "heard" });
  t.mock.timers.setTime(400_000);
  noteChange(queryClient, KEY);
  assert.notEqual(cacheStamp(queryClient, KEY), before);
});

test("eine Abfrage, die wegfiel und frisch lud, gleicht der alten nicht", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 1 });
  const before = cacheStamp(queryClient, KEY);
  // Beide Male ist es der erste Eintrag; nur sein Zeitpunkt unterscheidet sie.
  queryClient.removeQueries({ queryKey: KEY, exact: true });
  t.mock.timers.setTime(2_000);
  queryClient.setQueryData(KEY, { n: 1 });
  assert.notEqual(cacheStamp(queryClient, KEY), before);
});

test("gezeigt ist eine Abfrage nur, wenn jemand sie eingeschaltet hält", () => {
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

test("auf einen ersten Abruf, den niemand zeigt, wird gewartet, bis er da ist; danach gilt er als veraltet", async () => {
  const queryClient = client();
  const response = pending();
  const loader = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => response.promise });
  let settled = false;
  const waiting = fetchSettled(queryClient, KEY).then(() => {
    settled = true;
  });
  // Während des Abrufs trifft etwas ein, das seine Antwort womöglich nicht kennt.
  reloadAfterFetch(queryClient, KEY);
  await turn();
  assert.equal(settled, false, "der Abruf läuft noch");
  response.answer({ n: 1 });
  await loader;
  await waiting;
  await turn();
  const state = queryClient.getQueryState(KEY);
  assert.deepEqual(state?.data, { n: 1 });
  assert.equal(state?.fetchStatus, "idle");
  assert.equal(state?.isInvalidated, true);
});

test("auch nach einem gescheiterten Abruf gilt die Abfrage als veraltet", async () => {
  const queryClient = client();
  queryClient.setQueryData(KEY, { n: 0 });
  let fail = () => {};
  const failing = new Promise((_resolve, reject) => {
    fail = reject;
  });
  const loader = queryClient.fetchQuery({ queryKey: KEY, queryFn: () => failing, staleTime: 0 }).catch(() => {});
  reloadAfterFetch(queryClient, KEY);
  fail(new Error("der Server antwortet nicht"));
  await loader;
  await fetchSettled(queryClient, KEY);
  await turn();
  const state = queryClient.getQueryState(KEY);
  assert.equal(state?.status, "error");
  assert.equal(state?.isInvalidated, true);
});

test("löst ein zweiter Abruf den ersten ab, zählt der zweite", async () => {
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
  assert.equal(settled, false, "die Antwort des abgelösten Abrufs zählt nicht");
  responses[1]?.answer({ n: 2 });
  await waiting;
  assert.deepEqual(queryClient.getQueryData(KEY), { n: 2 });
  await Promise.all([first, second]);
  hide();
});

test("wo nichts unterwegs ist, gibt es nichts abzuwarten und nichts nachzumarkieren", async () => {
  const queryClient = client();
  await fetchSettled(queryClient, KEY);
  queryClient.setQueryData(KEY, { n: 0 });
  await fetchSettled(queryClient, KEY);
  reloadAfterFetch(queryClient, KEY);
  await turn();
  assert.equal(queryClient.getQueryState(KEY)?.isInvalidated, false);
});

test("ein abgebrochener erster Abruf hält niemanden auf", async () => {
  const queryClient = client();
  const response = pending();
  queryClient.fetchQuery({ queryKey: KEY, queryFn: () => response.promise }).catch(() => {});
  const waiting = fetchSettled(queryClient, KEY);
  await queryClient.cancelQueries({ queryKey: KEY, exact: true });
  await waiting;
  assert.equal(queryClient.getQueryState(KEY)?.fetchStatus, "idle");
});

test("unter einem Präfix fällt weg, was niemand zeigt, und lädt neu, was zu sehen ist; ein Loader behält seinen Abruf", async () => {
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
  assert.equal(fetches, 2, "was zu sehen ist, lädt neu");
  assert.equal(queryClient.getQueryState(people("verborgen")), undefined, "was niemand zeigt, fällt weg");
  assert.deepEqual(queryClient.getQueryData(spaces), { n: 0 });
  assert.equal(queryClient.getQueryState(spaces)?.isInvalidated, false, "außerhalb des Präfixes bleibt alles");
  response.answer({ n: 1 });
  assert.deepEqual(await loader, { n: 1 });
  await turn();
  assert.equal(
    queryClient.getQueryState(people("geladen"))?.isInvalidated,
    true,
    "nach dem Abruf des Loaders gilt er als veraltet",
  );
  hide();
});
