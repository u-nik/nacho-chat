import assert from "node:assert/strict";
import test from "node:test";
import { FOCUS_SIGNAL_INTERVAL_MS } from "../../src/constants/chat.ts";
import { createSignals } from "../../src/lib/realtime/signals.ts";

// Eine Uhr und Wecker von Hand: Die Zeit vergeht nur, wenn der Test es sagt.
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

test("ohne Verbindung geht nichts hinaus; steht sie, erfährt der Server alles, was gilt", () => {
  const { signals, send, take } = world();
  signals.active();
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  signals.typing(PLACE, false);
  assert.deepEqual(take(), []);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "activity" }, { type: "focus", spaceId: "s1", conversationId: "c1" }]);
});

test("Aktivität wird höchstens einmal je Minute gemeldet, und nur wenn etwas getan wurde", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  assert.deepEqual(take(), [], "wer nichts getan hat, meldet nichts");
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

test("eine neue Verbindung erfährt von der Aktivität der letzten zehn Minuten, nicht von älterer", () => {
  const { signals, send, take, pass } = world();
  signals.active();
  pass(9 * 60_000);
  signals.connected(send);
  assert.deepEqual(
    take(),
    [{ type: "activity", idleSeconds: 540 }],
    "mit dem Alter: Die zehn Minuten zählen nicht von vorn",
  );
  signals.disconnected();
  pass(60_000);
  signals.connected(send);
  assert.deepEqual(take(), []);
});

test("was nach einer Meldung mit Alter getan wird, erfährt der Server sofort", () => {
  const { signals, send, take, pass } = world();
  signals.active();
  pass(9 * 60_000 + 30_000);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "activity", idleSeconds: 570 }]);
  // Der Server zählt bis hierher vom alten Zeitpunkt: Wer fünf Sekunden später tippt, gälte sonst nach einer halben Minute als abwesend.
  pass(5_000);
  signals.active();
  assert.deepEqual(take(), [{ type: "activity" }]);
  // Danach gilt wieder die Pause zwischen zwei Meldungen.
  pass(5_000);
  signals.active();
  assert.deepEqual(take(), []);
  pass(60_000);
  signals.active();
  assert.deepEqual(take(), [{ type: "activity" }]);
});

test("der Fokus geht kurz nach dem Wechsel hinaus, derselbe nicht noch einmal", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  assert.deepEqual(take(), [], "erst nach einem Augenblick");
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

test("ein Wechsel, der erst abräumt und dann neu setzt, ist ein Signal; zurück zur selben Konversation ist keines", () => {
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

test("wer schnell durch die Konversationen läuft, sendet höchstens vier Signale je Sekunde", () => {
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
  // Zwischen zwei Signalen liegt mindestens der Abstand, den der Tab sich setzt: In keine Sekunde fallen mehr als vier.
  assert.ok(times.length >= 2, `${times.length} Signale`);
  for (let index = 1; index < times.length; index += 1) {
    const gap = times[index] - times[index - 1];
    assert.ok(gap >= FOCUS_SIGNAL_INTERVAL_MS, `${gap} ms zwischen zwei Signalen`);
  }
  for (const start of times) {
    const within = times.filter((time) => time >= start && time < start + 1_000).length;
    assert.ok(within <= 4, `${within} Signale in einer Sekunde`);
  }
  pass(1_000);
  assert.deepEqual(take().at(-1), { type: "focus", spaceId: "s1", conversationId: "c99" });
});

test("hört der Server für den Tab andere Konversationen, erfährt er noch einmal, welche vorn steht", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.regrouped();
  pass(1_000);
  assert.deepEqual(take(), [], "ohne Konversation vorn gibt es nichts zu sagen");
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  pass(1_000);
  take();
  // Der Beitritt zu c1 kam nach dem Fokus: Der Server hat ihn beim ersten Mal übergangen.
  signals.regrouped();
  signals.regrouped();
  signals.regrouped();
  pass(1_000);
  assert.deepEqual(take(), [{ type: "focus", spaceId: "s1", conversationId: "c1" }], "viele Events ergeben ein Signal");
  signals.disconnected();
  signals.regrouped();
  pass(1_000);
  assert.deepEqual(take(), []);
});

test("eine neue Verbindung erfährt sofort, was vorn steht, auch wenn ein Signal noch ausstand", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  signals.focus({ spaceId: "s1", conversationId: "c1" });
  signals.disconnected();
  pass(1_000);
  assert.deepEqual(take(), []);
  signals.connected(send);
  assert.deepEqual(take(), [{ type: "focus", spaceId: "s1", conversationId: "c1" }]);
  pass(1_000);
  assert.deepEqual(take(), [], "und kein zweites Mal");
});

test("wer tippt, sagt es höchstens alle drei Sekunden je Ort", () => {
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

test("aufgehört hat nur, wer vorher getippt hat; danach zählt das nächste Zeichen sofort", () => {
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

test("wessen Status gezeigt wird, geht gesammelt hinaus und jede Minute neu", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  const releaseAda = signals.watch("s1", "ada");
  signals.watch("s1", "ben");
  signals.watch("s1", "ada");
  assert.deepEqual(take(), [], "erst nach einem Augenblick, damit eine Liste eine Meldung ergibt");
  pass(100);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada", "ben"] }]);
  pass(60_000);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada", "ben"] }]);
  // Ada wird noch einmal gezeigt: Erst wenn beide Stellen weg sind, fehlt sie.
  releaseAda();
  releaseAda();
  pass(60_000);
  assert.deepEqual(take(), [{ type: "presence.watch", spaceId: "s1", memberIds: ["ada", "ben"] }]);
});

test("wer durch eine lange Liste rollt, meldet höchstens einmal je Sekunde und wartet nicht auf das Ende", () => {
  const { signals, send, take, pass } = world();
  signals.connected(send);
  for (let index = 0; index < 300; index += 1) {
    signals.watch("s1", `m${index}`);
    pass(10);
  }
  const during = take();
  assert.equal(during.length, 3, "nach 100 ms, dann je Sekunde");
  assert.ok(during.every((signal) => signal.type === "presence.watch"));
  pass(1_000);
  const [last] = take();
  assert.equal(last.memberIds.length, 200);
  assert.deepEqual(take(), []);
});

test("wer nicht mehr gezeigt wird, fehlt in der nächsten Meldung; ohne jemanden gibt es keine", () => {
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

test("nach einem Abriss fragt die neue Verbindung nach allen, die gezeigt werden", () => {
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

test("gemeldet wird der Space, der zuletzt jemanden zeigte, und höchstens so viele wie erlaubt", () => {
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
