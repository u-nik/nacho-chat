import assert from "node:assert/strict";
import test from "node:test";
import { reconnectDelay } from "../../src/lib/realtime/backoff.ts";

test("the first attempt waits between half a second and a full second", () => {
  assert.equal(reconnectDelay(0, 0), 500);
  assert.equal(reconnectDelay(0, 0.999), 1000);
});

test("the wait doubles with each failed attempt", () => {
  assert.equal(reconnectDelay(1, 0), 1000);
  assert.equal(reconnectDelay(3, 0), 4000);
});

test("the wait stays between 15 and 30 seconds, even after very many attempts", () => {
  for (const attempt of [5, 6, 10_000]) {
    assert.equal(reconnectDelay(attempt, 0), 15_000);
    assert.equal(reconnectDelay(attempt, 0.5), 22_500);
    assert.ok(reconnectDelay(attempt, 0.999999) <= 30_000);
  }
});
