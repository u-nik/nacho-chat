import assert from "node:assert/strict";
import test from "node:test";
import { reconnectDelay } from "../../src/lib/realtime/backoff.ts";

test("erster Versuch wartet zwischen einer halben und einer ganzen Sekunde", () => {
  assert.equal(reconnectDelay(0, 0), 500);
  assert.equal(reconnectDelay(0, 0.999), 1000);
});

test("die Wartezeit verdoppelt sich je Fehlversuch", () => {
  assert.equal(reconnectDelay(1, 0), 1000);
  assert.equal(reconnectDelay(3, 0), 4000);
});

test("die Wartezeit bleibt zwischen 15 und 30 Sekunden, auch nach sehr vielen Versuchen", () => {
  for (const attempt of [5, 6, 10_000]) {
    assert.equal(reconnectDelay(attempt, 0), 15_000);
    assert.equal(reconnectDelay(attempt, 0.5), 22_500);
    assert.ok(reconnectDelay(attempt, 0.999999) <= 30_000);
  }
});
