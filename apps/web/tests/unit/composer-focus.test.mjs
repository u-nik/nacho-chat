import assert from "node:assert/strict";
import test from "node:test";
import { grantComposerFocus, registerComposer, requestComposerFocus } from "../../src/lib/composer-focus.ts";

// Ein Eingabefeld, das zählt, wie oft es den Fokus nehmen sollte; `free` sagt, ob es ihn bekommt.
function field(free = () => true) {
  const calls = { count: 0 };
  return {
    calls,
    focus: () => {
      calls.count += 1;
      return free();
    },
  };
}

test("das Eingabefeld der Konversation, zu der gewechselt wurde, nimmt den Fokus einmal, sobald es steht", () => {
  requestComposerFocus("c1", 1000);
  const other = field();
  const leaveOther = registerComposer("c2", other.focus, 1100);
  assert.equal(other.calls.count, 0, "eine andere Konversation ist nicht gemeint");
  leaveOther();

  const wanted = field();
  const leave = registerComposer("c1", wanted.focus, 1200);
  assert.equal(wanted.calls.count, 1);
  assert.equal(grantComposerFocus(1300), false, "die Bitte gilt einmal");
  assert.equal(wanted.calls.count, 1);
  leave();
});

test("steht das Eingabefeld schon, erfüllt sich die Bitte beim nächsten Versuch", () => {
  const shown = field();
  const leave = registerComposer("c1", shown.focus, 1000);
  assert.equal(shown.calls.count, 0, "ohne Bitte nimmt das Feld den Fokus nicht");
  requestComposerFocus("c1", 1100);
  assert.equal(grantComposerFocus(1200), true);
  assert.equal(shown.calls.count, 1);
  leave();
});

test("hält ein Dialog den Fokus fest, bleibt die Bitte, bis er schließt", () => {
  let trapped = true;
  const input = field(() => !trapped);
  requestComposerFocus("c1", 1000);
  const leave = registerComposer("c1", input.focus, 1100);
  assert.equal(input.calls.count, 1, "der Versuch scheitert am Dialog");
  trapped = false;
  assert.equal(grantComposerFocus(1200), true);
  assert.equal(grantComposerFocus(1300), false);
  assert.equal(input.calls.count, 2);
  leave();
});

test("wer zu einem Space wechselt, schreibt in der Konversation weiter, in der er öffnet", () => {
  const old = field();
  const leaveOld = registerComposer("c1", old.focus, 1000);
  requestComposerFocus(null, 1100);
  assert.equal(grantComposerFocus(1200), false, "das Feld, das noch steht, ist nicht gemeint");
  assert.equal(old.calls.count, 0);
  leaveOld();
  const next = field();
  const leave = registerComposer("c7", next.focus, 1300);
  assert.equal(next.calls.count, 1);
  assert.equal(grantComposerFocus(1400), false, "die Bitte gilt einmal");
  leave();
});

test("erscheint das Eingabefeld nicht bald, verfällt die Bitte", () => {
  requestComposerFocus("c1", 1000);
  const late = field();
  const leave = registerComposer("c1", late.focus, 6000);
  assert.equal(late.calls.count, 0);
  assert.equal(grantComposerFocus(6001), false);
  leave();
});

test("die letzte Bitte gilt, und ein abgemeldetes Feld bekommt nichts mehr", () => {
  requestComposerFocus("c1", 1000);
  requestComposerFocus("c2", 1001);
  const first = field();
  const leaveFirst = registerComposer("c1", first.focus, 1002);
  assert.equal(first.calls.count, 0);
  leaveFirst();

  const second = field();
  const leaveSecond = registerComposer("c2", second.focus, 1003);
  assert.equal(second.calls.count, 1);
  leaveSecond();
  requestComposerFocus("c2", 1004);
  assert.equal(grantComposerFocus(1005), false);
  assert.equal(second.calls.count, 1);
  // Die offene Bitte soll den nächsten Test nicht treffen.
  assert.equal(grantComposerFocus(9999), false);
});
