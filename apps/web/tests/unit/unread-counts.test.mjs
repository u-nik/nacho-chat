import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { UNREAD_CHECK_PACE_MS, UNREAD_OVERLAP_MS, UNREAD_RELOAD_PACE_MS } from "../../src/constants/chat.ts";
import { cacheStamp } from "../../src/lib/queries/changes.ts";
import { countUnread, reloadUnreadPaced, writeUnread } from "../../src/lib/queries/unread-counts.ts";

const COUNTS = ["get", "/api/v1/account/unread"];
const SPACE = "s";

// Every test starts an hour after the one before, and ends with no reload due: the module remembers its last check.
let start = 1_000_000;

// A page that shows the counters of a server, with the clock in the hands of the test. The server reads its counters at
// once and answers after `latency`.
async function setup(t, latency = 0) {
  start += 3_600_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start });
  const server = { unread: 0, mentions: 0, requests: 0, latency: 0 };
  const answer = () => ({
    spaces: [{ spaceId: SPACE, unreadCount: server.unread, mentionCount: server.mentions, threadCount: 0 }],
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  const observer = new QueryObserver(queryClient, {
    queryKey: COUNTS,
    queryFn: async () => {
      server.requests += 1;
      const counts = answer();
      if (server.latency > 0) {
        await new Promise((resolve) => setTimeout(resolve, server.latency));
      }
      return counts;
    },
  });
  const hide = observer.subscribe(() => {});
  t.after(async () => {
    await page.wait(2 * UNREAD_CHECK_PACE_MS);
    hide();
    queryClient.clear();
  });
  const page = {
    queryClient,
    server,
    // Lets time pass, a little at a time, so that what a timer starts gets its answer.
    async wait(ms) {
      for (let passed = 0; passed < ms; passed += 50) {
        t.mock.timers.tick(Math.min(50, ms - passed));
        for (let turn = 0; turn < 20; turn += 1) {
          await Promise.resolve();
        }
      }
    },
    async reload() {
      void queryClient.invalidateQueries({ queryKey: COUNTS, exact: true });
      await page.wait(50);
    },
    // The server stores a message; the page hears of it with `hear`.
    store(mentions = 0) {
      server.unread += 1;
      server.mentions += mentions;
    },
    hear(mentions = 0) {
      countUnread(queryClient, COUNTS, SPACE, mentions);
    },
    shown() {
      const entry = queryClient.getQueryData(COUNTS).spaces[0];
      return { unread: entry.unreadCount, mentions: entry.mentionCount };
    },
  };
  await page.wait(50);
  assert.equal(server.requests, 1);
  server.latency = latency;
  return page;
}

test("a message that the last answer includes already ends up counted once, and so does its mention", async (t) => {
  const page = await setup(t);
  // The event is held back until the answer with its message has arrived.
  page.store(1);
  await page.reload();
  assert.deepEqual(page.shown(), { unread: 1, mentions: 1 });
  page.hear(1);
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.deepEqual(page.shown(), { unread: 1, mentions: 1 });
  assert.equal(page.server.requests, 3);
});

test("a message counts at once, also right after an answer", async (t) => {
  const page = await setup(t);
  page.store();
  page.hear();
  assert.deepEqual(page.shown(), { unread: 1, mentions: 0 });
  page.store(1);
  page.hear(1);
  assert.deepEqual(page.shown(), { unread: 2, mentions: 1 });
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.deepEqual(page.shown(), { unread: 2, mentions: 1 });
});

test("long after the last answer, messages cause no request, however close they follow one another", async (t) => {
  const page = await setup(t);
  await page.wait(UNREAD_OVERLAP_MS);
  for (let count = 0; count < 50; count += 1) {
    page.store();
    page.hear();
    await page.wait(100);
  }
  assert.deepEqual(page.shown(), { unread: 50, mentions: 0 });
  await page.wait(10_000);
  assert.equal(page.server.requests, 1);
});

test("what the page writes itself is no answer: the next message causes no request", async (t) => {
  const page = await setup(t);
  await page.wait(UNREAD_OVERLAP_MS);
  const before = cacheStamp(page.queryClient, COUNTS);
  writeUnread(page.queryClient, COUNTS, (counts) => ({ ...counts, spaces: [...counts.spaces] }));
  assert.notEqual(cacheStamp(page.queryClient, COUNTS), before, "whoever fetches by hand sees the write");
  page.store();
  page.hear();
  await page.wait(10_000);
  assert.equal(page.server.requests, 1);
});

// The answers as fast as the test can give them, and at the target of the specification for read calls (4.1).
for (const latency of [0, 200]) {
  for (const spacing of [100, 1_500, 2_500]) {
    test(`messages every ${spacing} ms, answers after ${latency} ms: not a request each`, async (t) => {
      const page = await setup(t, latency);
      const length = 60_000;
      const messages = length / spacing;
      for (let count = 0; count < messages; count += 1) {
        page.store();
        page.hear();
        await page.wait(spacing);
      }
      const checks = page.server.requests - 1;
      assert.ok(checks > 0);
      assert.ok(checks <= 1 + length / UNREAD_CHECK_PACE_MS, `${checks} requests for ${messages} messages`);
      await page.wait(10_000);
      assert.deepEqual(page.shown(), { unread: messages, mentions: 0 });
    });
  }
}

test("each browser checks after its own delay", async (t) => {
  for (const [random, delay] of [
    [0, UNREAD_RELOAD_PACE_MS / 2],
    [1, UNREAD_RELOAD_PACE_MS],
  ]) {
    await t.test(`${delay} ms`, async (t) => {
      t.mock.method(Math, "random", () => random);
      const page = await setup(t);
      page.store();
      page.hear();
      await page.wait(delay - 50);
      assert.equal(page.server.requests, 1);
      await page.wait(50);
      assert.equal(page.server.requests, 2);
    });
  }
});

test("a message that the answer to a check includes already ends up counted once as well", async (t) => {
  const page = await setup(t);
  page.store();
  page.hear();
  // The second message is stored before the check asks and heard of after its answer.
  page.store();
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.deepEqual(page.shown(), { unread: 2, mentions: 0 });
  page.hear();
  await page.wait(UNREAD_CHECK_PACE_MS);
  assert.deepEqual(page.shown(), { unread: 2, mentions: 0 });
});

for (const included of [true, false]) {
  test(`a message heard of during a fetch counts once, its answer ${included ? "with" : "without"} it`, async (t) => {
    const page = await setup(t, 200);
    await page.wait(UNREAD_OVERLAP_MS);
    if (included) {
      page.store(1);
    }
    await page.reload();
    if (!included) {
      page.store(1);
    }
    page.hear(1);
    // The fetch that follows the one in flight is enough.
    await page.wait(500);
    assert.deepEqual(page.shown(), { unread: 1, mentions: 1 });
    await page.wait(10_000);
    assert.equal(page.server.requests, 3);
  });
}

test("what the person read during a check does not wait for the distance to the next one", async (t) => {
  t.mock.method(Math, "random", () => 1);
  const page = await setup(t, 200);
  page.store();
  page.hear();
  // The check is under way, and its answer still counts the message as unread.
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.equal(page.server.requests, 2);
  page.server.unread = 0;
  writeUnread(page.queryClient, COUNTS, () => ({ spaces: [] }));
  await page.wait(500);
  assert.deepEqual(page.shown(), { unread: 0, mentions: 0 });
  assert.equal(page.server.requests, 3);
});

test("a reload that is due sooner serves the check too", async (t) => {
  const page = await setup(t);
  // The first check is over; the next one keeps its distance.
  page.store();
  page.hear();
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  page.store();
  page.hear();
  reloadUnreadPaced(page.queryClient, COUNTS);
  reloadUnreadPaced(page.queryClient, COUNTS);
  assert.equal(page.server.requests, 2);
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.equal(page.server.requests, 3);
  await page.wait(10_000);
  assert.equal(page.server.requests, 3);
  assert.deepEqual(page.shown(), { unread: 2, mentions: 0 });
});

test("a check that another reload served early does not hold up the next one for longer", async (t) => {
  const page = await setup(t);
  page.store();
  page.hear();
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  // The next check waits for its distance; a reload for another reason comes first and serves it.
  page.store();
  page.hear();
  reloadUnreadPaced(page.queryClient, COUNTS);
  // Its answer includes a message the page hears of afterwards.
  await page.wait(UNREAD_RELOAD_PACE_MS - 50);
  page.store();
  await page.wait(100);
  assert.equal(page.server.requests, 3);
  page.hear();
  assert.deepEqual(page.shown(), { unread: 4, mentions: 0 });
  await page.wait(UNREAD_CHECK_PACE_MS);
  assert.deepEqual(page.shown(), { unread: 3, mentions: 0 });
});

test("further messages do not put off a check that is due", async (t) => {
  const page = await setup(t);
  for (let passed = 0; passed <= UNREAD_RELOAD_PACE_MS; passed += 100) {
    page.store();
    page.hear();
    await page.wait(100);
  }
  assert.equal(page.server.requests, 2);
});

test("a check that also serves a reload for another reason still keeps its distance to the next one", async (t) => {
  const page = await setup(t);
  page.store();
  page.hear();
  reloadUnreadPaced(page.queryClient, COUNTS);
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.equal(page.server.requests, 2);
  page.store();
  page.hear();
  await page.wait(UNREAD_RELOAD_PACE_MS + 50);
  assert.equal(page.server.requests, 2);
  await page.wait(UNREAD_CHECK_PACE_MS);
  assert.equal(page.server.requests, 3);
});
