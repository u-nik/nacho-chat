import assert from "node:assert/strict";
import test from "node:test";
import { FORMULA_LENGTH_MAX, FORMULA_TIME_MAX_MS } from "../../src/constants/chat.ts";
import { WebWorker } from "./support/web-worker.mjs";

// The worker never answers for this one, as if it were stuck on it.
const STUCK = "x^{stuck}";

let started = 0;
// What the page sent to its workers, in this order.
let sent = [];

class CountedWorker extends WebWorker {
  constructor(url) {
    super(url);
    started += 1;
  }

  postMessage(message) {
    sent.push(message.source);
    if (message.source !== STUCK) {
      super.postMessage(message);
    }
  }
}

// The module keeps its worker and what waits for it: every test gets one of its own.
async function runner(name, Worker) {
  started = 0;
  sent = [];
  globalThis.Worker = Worker;
  return await import(`../../src/lib/formula-runner.ts?${name}`);
}

test("one worker reads the formulas, the one asked for last first", async () => {
  const { readFormula } = await runner("order", CountedWorker);
  assert.equal((await readFormula("x", false)).name, "math");
  sent = [];
  const formulas = await Promise.all(["a", "b", "c"].map((source) => readFormula(source, true)));
  assert.ok(formulas.every((formula) => formula.attributes.displaystyle === "true"));
  assert.deepEqual(sent, ["a", "c", "b"]);
  assert.equal(await readFormula("\\frac{", false), null);
  assert.equal(started, 1);
});

test("a formula that takes too long stays its source, and a new worker takes the rest", async () => {
  const { readFormula } = await runner("stuck", CountedWorker);
  await readFormula("x", false);
  const begin = performance.now();
  const [stuck, after] = await Promise.all([readFormula(STUCK, false), readFormula("a", false)]);
  assert.equal(stuck, null);
  assert.equal(after.name, "math");
  assert.ok(performance.now() - begin >= FORMULA_TIME_MAX_MS - 1);
  assert.equal(started, 2);
});

test("a formula above the bound does not reach the worker", async () => {
  const { readFormula } = await runner("bound", CountedWorker);
  assert.equal(await readFormula("x".repeat(FORMULA_LENGTH_MAX + 1), false), null);
  assert.equal(started, 0);
  assert.equal((await readFormula("x".repeat(FORMULA_LENGTH_MAX), false)).name, "math");
});

test("if no worker can be started, the formulas stay their source, and the next one tries again", async () => {
  const without = await runner("without", undefined);
  assert.equal(await without.readFormula("x", false), null);

  const { readFormula } = await runner(
    "refused",
    class {
      constructor() {
        throw new Error("refused");
      }
    },
  );
  await assert.rejects(readFormula("x", false), /refused/);
  globalThis.Worker = CountedWorker;
  assert.equal((await readFormula("x", false)).name, "math");
});
