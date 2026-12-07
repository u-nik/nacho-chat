import assert from "node:assert/strict";
import test from "node:test";
import { FOCUS_SIGNAL_INTERVAL_MS } from "../../src/constants/chat.ts";
import { createSignals } from "../../src/lib/realtime/signals.ts";

// A hand-driven clock and timers: time passes only when the test says so.
function world() {
  let now = 0;
  let timers = [];
  const sent = [];
  const signals = createSignals({
    now: () => now,
    after: (ms, run) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((entry) => entry !== timer);
      };
    },
  });
  return {
    signals,
    sent,
    send: (signal) => sent.push(signal),
    pass: (ms) => {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((entry) => entry.at <= end).sort((left, right) => left.at - right.at)[0];
        if (due === undefined) {
          break;
        }
        timers = timers.filter((entry) => entry !== due);
        now = due.at;
        due.run();
      }
      now = end;
    },
    take: () => sent.splice(0),
  };
}

const PLACE = { spaceId: "s1", conversationId: "c1", threadRootId: null };

test("without a connection nothing goes out; once it is up, the server learns everything that applies", () => {
  const { signals, send, take } = world();
  signals.active();
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  signals.typing(PLACE, false);
  assert.deepEqual(take(), []);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "activity" }, { type: "focus", spaceId: "s1", conversationId: "c1" }]);
});

test("activity is reported at most once per minute, and only if something was done", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  assert.deepEqual(take(), [], "whoever did nothing reports nothing");
  signals.active();
  signals.active();
  assert.deepEqual(take(), [{ type: "activity" }]);
  pass(59_000);
  signals.active();
  assert.deepEqual(take(), []);
  pass(1_000);
  signals.active();
  assert.deepEqual(take(), [{ type: "activity" }]);
});

test("a new connection learns of activity from the last ten minutes, not of older activity", () => {
  const { signals, send, take, pass } = world();
  signals.active();
  pass(9 * 60_000);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "activity", idleSeconds: 540 }], "with the age: the ten minutes do not start over");
  signals.disconnected();
  pass(60_000);
  signals.connected(send);
  assert.deepEqual(take(), []);
});

test("what is done after a report with an age reaches the server at once", () => {
  const { signals, send, take, pass } = world();
  signals.active();
  pass(9 * 60_000 + 30_000);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "activity", idleSeconds: 570 }]);
  // Up to here the server counts from the old time: whoever types five seconds later would otherwise count as away
  // after half a minute.
  pass(5_000);
  signals.active();
  assert.deepEqual(take(), [{ type: "activity" }]);
  // After that the pause between two reports applies again.
  pass(5_000);
  signals.active();
  assert.deepEqual(take(), []);
  pass(60_000);
  signals.active();
  assert.deepEqual(take(), [{ type: "activity" }]);
});

test("the focus goes out shortly after the switch, the same one not again", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  assert.deepEqual(take(), [], "only after a moment");
  pass(50);
  assert.deepEqual(take(), [{ type: "focus", spaceId: "s1", conversationId: "c1" }]);
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  pass(1_000);
  assert.deepEqual(take(), []);
  signals.focus(null);
  signals.focus(null);
  pass(50);
  assert.deepEqual(take(), [{ type: "focus" }]);
});

test("a switch that first clears and then sets again is one signal; back to the same conversation is none", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  pass(1_000);
  take();
  signals.focus(null);
  signals.focus({ spaceId: "s1", conversationId: "c2" });
  pass(1_000);
  assert.deepEqual(take(), [{ type: "focus", spaceId: "s1", conversationId: "c2" }]);
  signals.focus(null);
  signals.focus({ spaceId: "s1", conversationId: "c2" });
  pass(1_000);
  assert.deepEqual(take(), []);
});

test("whoever moves quickly through the conversations sends at most four signals per second", () => {
  const { signals, sent, send, take, pass } = world();
  signals.connected(send);
  const times = [];
  for (let index = 0; index < 100; index += 1) {
    signals.focus({ spaceId: "s1", conversationId: `c${index}` });
    for (let ms = 0; ms < 10; ms += 1) {
      pass(1);
      times.push(...sent.splice(0).map(() => index * 10 + ms + 1));
    }
  }
  // Between two signals there is at least the gap the tab sets itself: no second holds more than four.
  assert.ok(times.length >= 2, `${times.length} signals`);
  for (let index = 1; index < times.length; index += 1) {
    const gap = times[index] - times[index - 1];
    assert.ok(gap >= FOCUS_SIGNAL_INTERVAL_MS, `${gap} ms between two signals`);
  }
  for (const start of times) {
    const within = times.filter((time) => time >= start && time < start + 1_000).length;
    assert.ok(within <= 4, `${within} signals in one second`);
  }
  pass(1_000);
  assert.deepEqual(take().at(-1), { type: "focus", spaceId: "s1", conversationId: "c99" });
});

test("if the server listens to other conversations for the tab, it learns again which one is in front", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.regrouped();
  pass(1_000);
  assert.deepEqual(take(), [], "without a conversation in front there is nothing to say");
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  pass(1_000);
  take();
  // Joining c1 came after the focus: the server skipped it the first time.
  signals.regrouped();
  signals.regrouped();
  signals.regrouped();
  pass(1_000);
  assert.deepEqual(take(), [{ type: "focus", spaceId: "s1", conversationId: "c1" }], "many events yield one signal");
  signals.disconnected();
  signals.regrouped();
  pass(1_000);
  assert.deepEqual(take(), []);
});

test("a new connection learns at once what is in front, even if a signal was still pending", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  signals.disconnected();
  pass(1_000);
  assert.deepEqual(take(), []);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "focus", spaceId: "s1", conversationId: "c1" }]);
  pass(1_000);
  assert.deepEqual(take(), [], "and not a second time");
});

test("whoever types says so at most every three seconds per place", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.typing(PLACE, false);
  signals.typing(PLACE, false);
  pass(2_999);
  signals.typing(PLACE, false);
  assert.deepEqual(take(), [{ type: "typing", spaceId: "s1", conversationId: "c1" }]);
  pass(1);
  signals.typing(PLACE, false);
  assert.deepEqual(take(), [{ type: "typing", spaceId: "s1", conversationId: "c1" }]);
  signals.typing({ ...PLACE, threadRootId: "n1" }, false);
  assert.deepEqual(take(), [{ type: "typing", spaceId: "s1", conversationId: "c1", threadRootId: "n1" }]);
});

test("only whoever typed before has stopped; afterwards the next character counts at once", () => {
  const { signals, send, take } = world();
  signals.connected(send);
  signals.typing(PLACE, true);
  assert.deepEqual(take(), []);
  signals.typing(PLACE, false);
  signals.typing(PLACE, true);
  signals.typing(PLACE, true);
  signals.typing(PLACE, false);
  assert.deepEqual(take(), [
    { type: "typing", spaceId: "s1", conversationId: "c1" },
    { type: "typing", spaceId: "s1", conversationId: "c1", stopped: true },
    { type: "typing", spaceId: "s1", conversationId: "c1" },
  ]);
});

test("whose status is shown goes out batched and again every minute", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  const releaseAda = signals.watch("s1", "ada");
  signals.watch("s1", "ben");
  signals.watch("s1", "ada");
  assert.deepEqual(take(), [], "only after a moment, so that a list yields one report");
  pass(100);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada", "ben"] }]);
  pass(60_000);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada", "ben"] }]);
  // Ada is shown a second time: only when both places are gone is she missing.
  releaseAda();
  releaseAda();
  pass(60_000);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada", "ben"] }]);
});

test("whoever scrolls through a long list reports at most once per second and does not wait for the end", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  for (let index = 0; index < 300; index += 1) {
    signals.watch("s1", `m${index}`);
    pass(10);
  }
  const during = take();
  assert.equal(during.length, 3, "after 100 ms, then every second");
  assert.ok(during.every((signal) => signal.type === "presence.watch"));
  pass(1_000);
  const [last] = take();
  assert.equal(last.memberIds.length, 200);
  assert.deepEqual(take(), []);
});

test("whoever is no longer shown is missing from the next report; without anyone there is none", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  const releaseAda = signals.watch("s1", "ada");
  const releaseBen = signals.watch("s1", "ben");
  pass(100);
  take();
  releaseAda();
  pass(60_000);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ben"] }]);
  releaseBen();
  pass(120_000);
  assert.deepEqual(take(), []);
});

test("after a disconnect the new connection asks for everyone shown", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.watch("s1", "ada");
  pass(100);
  take();
  signals.disconnected();
  pass(120_000);
  assert.deepEqual(take(), []);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada"] }]);
});

test("the Space that last showed someone is reported, and at most as many as allowed", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.watch("s1", "ada");
  for (let index = 0; index < 250; index += 1) {
    signals.watch("s2", `m${index}`);
  }
  pass(100);
  const [watch] = take();
  assert.equal(watch.spaceId, "s2");
  assert.equal(watch.memberIds.length, 200);
});
