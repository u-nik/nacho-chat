import assert from "node:assert/strict";
import test from "node:test";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { HISTORY_PAGE_SIZE, HISTORY_PAGES_MAX } from "../../src/constants/chat.ts";
import { HISTORY_WINDOW, historyBounds, historyMessages, latestPage, placeMessage } from "../../src/lib/messages.ts";
import { trimUnlessShown } from "../../src/lib/queries/changes.ts";

const KEY = ["get", "/messages", { params: { path: { spaceId: "s", conversationId: "c" } } }];
// The conversation of these tests has this many messages: three times what a window holds.
const LAST = 3 * HISTORY_PAGES_MAX * HISTORY_PAGE_SIZE;
const WINDOW = HISTORY_PAGES_MAX * HISTORY_PAGE_SIZE;

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function message(seq, overrides = {}) {
  return {
    id: `id-${seq}`,
    conversationId: "c",
    seq,
    clientId: `client-${seq}`,
    author: { id: "m-ada", name: "Ada", status: "active" },
    body: `Nachricht ${seq}`,
    reactions: [],
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: "2030-03-05T12:00:00Z",
    ...overrides,
  };
}

// The page the server answers a cursor with: the messages before or after a sequence number, or the newest.
function page(param) {
  let from = Math.max(1, LAST - HISTORY_PAGE_SIZE + 1);
  let to = LAST;
  if (param.before !== undefined) {
    to = param.before - 1;
    from = Math.max(1, to - HISTORY_PAGE_SIZE + 1);
  } else if (param.after !== undefined) {
    from = param.after + 1;
    to = Math.min(LAST, param.after + HISTORY_PAGE_SIZE);
  }
  return { items: Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => message(from + index)) };
}

// Lets everything run that is already queued.
function turn() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Shows the conversation like a view does, with the window's limit and cursors, and waits for its first page. `calls`
// collects the cursors it asks the server with.
async function show(queryClient, calls = []) {
  const observer = new InfiniteQueryObserver(queryClient, {
    queryKey: KEY,
    queryFn: ({ pageParam }) => {
      calls.push(pageParam);
      return page(pageParam);
    },
    initialPageParam: {},
    ...HISTORY_WINDOW,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const hide = observer.subscribe(() => {});
  while (queryClient.getQueryData(KEY) === undefined) {
    await turn();
  }
  return { observer, hide };
}

function bounds(queryClient) {
  return historyBounds(queryClient.getQueryData(KEY).pages);
}

// The window after scrolling back so far that its newest page is gone.
async function scrolledBack(queryClient, calls = []) {
  const view = await show(queryClient, calls);
  for (let loaded = 1; loaded <= HISTORY_PAGES_MAX; loaded++) {
    await view.observer.fetchPreviousPage();
  }
  return view;
}

test("loading older messages beyond the limit drops the newest page", async () => {
  const queryClient = client();
  const { observer } = await show(queryClient);
  for (let loaded = 1; loaded < HISTORY_PAGES_MAX; loaded++) {
    await observer.fetchPreviousPage();
  }
  // Up to the limit everything stays.
  assert.equal(queryClient.getQueryData(KEY).pages.length, HISTORY_PAGES_MAX);
  assert.deepEqual(bounds(queryClient), { first: LAST - WINDOW + 1, last: LAST });

  await observer.fetchPreviousPage();
  const data = queryClient.getQueryData(KEY);
  assert.equal(data.pages.length, HISTORY_PAGES_MAX);
  assert.equal(data.pageParams.length, HISTORY_PAGES_MAX);
  assert.deepEqual(bounds(queryClient), {
    first: LAST - WINDOW - HISTORY_PAGE_SIZE + 1,
    last: LAST - HISTORY_PAGE_SIZE,
  });
  // The page that leads the window is the one just fetched, with its cursor.
  assert.deepEqual(data.pageParams[0], { before: LAST - WINDOW + 1 });
});

test("loading newer messages beyond the limit drops the oldest page, and its cursor starts at what is left", async () => {
  const queryClient = client();
  const calls = [];
  const { observer } = await scrolledBack(queryClient, calls);
  const before = bounds(queryClient);

  await observer.fetchNextPage();
  assert.deepEqual(calls.at(-1), { after: before.last });
  const data = queryClient.getQueryData(KEY);
  assert.equal(data.pages.length, HISTORY_PAGES_MAX);
  assert.equal(data.pageParams.length, HISTORY_PAGES_MAX);
  assert.deepEqual(bounds(queryClient), { first: before.first + HISTORY_PAGE_SIZE, last: LAST });
  // Back up again: the cursor is the first message that is still there, not the one that was dropped.
  await observer.fetchPreviousPage();
  assert.deepEqual(calls.at(-1), { before: before.first + HISTORY_PAGE_SIZE });
  assert.deepEqual(bounds(queryClient), before);
});

test("back to the start of the conversation and forward to its end, the window never holds more than its limit", async () => {
  const queryClient = client();
  const { observer } = await show(queryClient);
  const held = () => {
    const data = queryClient.getQueryData(KEY);
    const messages = historyMessages(data);
    const range = historyBounds(data.pages);
    // Whole pages without a gap or a duplicate between them.
    assert.equal(messages.length, range.last - range.first + 1);
    assert.equal(
      data.pages.reduce((count, entry) => count + entry.items.length, 0),
      messages.length,
    );
    assert.ok(data.pages.length <= HISTORY_PAGES_MAX);
    assert.ok(messages.length <= WINDOW);
    return range;
  };
  while (held().first > 1) {
    await observer.fetchPreviousPage();
  }
  assert.deepEqual(held(), { first: 1, last: WINDOW });
  while (held().last < LAST) {
    await observer.fetchNextPage();
  }
  assert.deepEqual(held(), { first: LAST - WINDOW + 1, last: LAST });
});

test("a reload fetches the window again from its oldest page on and no more pages than it holds", async () => {
  const queryClient = client();
  const calls = [];
  await scrolledBack(queryClient, calls);
  const before = bounds(queryClient);
  calls.length = 0;
  await queryClient.invalidateQueries({ queryKey: KEY, exact: true });
  assert.equal(calls.length, HISTORY_PAGES_MAX);
  assert.deepEqual(calls[0], { before: before.first + HISTORY_PAGE_SIZE });
  assert.deepEqual(calls[1], { after: before.first + HISTORY_PAGE_SIZE - 1 });
  assert.deepEqual(bounds(queryClient), before);
});

test("what arrives for a range the window has dropped is not written into it", async () => {
  const queryClient = client();
  await scrolledBack(queryClient);
  const window = queryClient.getQueryData(KEY);
  const range = bounds(queryClient);
  assert.equal(range.last, LAST - HISTORY_PAGE_SIZE);

  // A new message at the end of the conversation does not connect to the window. The conversation is known to reach
  // further than the window: paging brings the message, and nothing reloads.
  const created = placeMessage(window, message(LAST + 1), LAST);
  assert.equal(created.history, window);
  assert.equal(created.reload, false);
  // Without knowing how far the conversation reaches, the window counts as stale.
  const unknown = placeMessage(window, message(LAST + 1), null);
  assert.equal(unknown.history, window);
  assert.equal(unknown.reload, true);
  // An edit to a message of the dropped page, at either end: the page comes fresh from the server when it is loaded.
  const edit = { body: "bearbeitet", revision: 2, editedAt: "2030-03-05T12:01:00Z" };
  const newer = placeMessage(window, message(LAST - 10, edit), LAST + 1);
  assert.equal(newer.history, window);
  assert.equal(newer.reload, false);
  const older = placeMessage(window, message(range.first - 10, edit), LAST + 1);
  assert.equal(older.history, window);
  assert.equal(older.reload, false);
});

// What a view does with its slice when it goes (use-history.ts, use-thread.ts).
function shed(queryClient, atEnd) {
  return trimUnlessShown(queryClient, KEY, (slice) => (atEnd ? latestPage(slice) : null));
}

test("a window nobody shows any more keeps its newest page", async () => {
  const queryClient = client();
  const { observer, hide } = await show(queryClient);
  await observer.fetchPreviousPage();
  await observer.fetchPreviousPage();
  // What arrived while it was shown made the last page longer than a page.
  const more = [message(LAST + 1), message(LAST + 2)];
  queryClient.setQueryData(KEY, (data) => ({
    ...data,
    pages: data.pages.map((entry, index) =>
      index === data.pages.length - 1 ? { ...entry, items: [...entry.items, ...more] } : entry,
    ),
  }));

  // As long as someone shows it, nothing goes.
  await shed(queryClient, true);
  assert.equal(queryClient.getQueryData(KEY).pages.length, 3);

  hide();
  await shed(queryClient, true);
  const data = queryClient.getQueryData(KEY);
  assert.equal(data.pages.length, 1);
  assert.deepEqual(data.pageParams, [{}]);
  assert.deepEqual(bounds(queryClient), { first: LAST + 2 - HISTORY_PAGE_SIZE + 1, last: LAST + 2 });
  // One page is all there is to shed.
  await shed(queryClient, true);
  assert.equal(queryClient.getQueryData(KEY), data);
  // Shown again, it reloads as the end of the conversation and stays one page.
  const calls = [];
  await show(queryClient, calls);
  await queryClient.invalidateQueries({ queryKey: KEY, exact: true });
  assert.deepEqual(calls, [{}]);
});

test("a window that no longer reached the end goes entirely, unless someone shows it", async () => {
  const queryClient = client();
  const { hide } = await scrolledBack(queryClient);
  await shed(queryClient, false);
  assert.equal(queryClient.getQueryData(KEY).pages.length, HISTORY_PAGES_MAX);
  hide();
  await shed(queryClient, false);
  assert.equal(queryClient.getQueryData(KEY), undefined);
});
