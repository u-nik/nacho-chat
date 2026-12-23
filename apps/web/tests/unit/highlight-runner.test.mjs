import assert from "node:assert/strict";
import test from "node:test";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_TIME_MAX_MS } from "../../src/constants/chat.ts";
import { WebWorker } from "./support/web-worker.mjs";

// Sixty characters on which one regular expression of the language runs for seconds, and every few more double that.
const STUCK = "a\\".repeat(40);

let started = 0;

class CountedWorker extends WebWorker {
  constructor(url) {
    super(url);
    started += 1;
  }
}

class BrokenWorker {
  constructor() {
    queueMicrotask(() => this.onerror?.({ message: "not found" }));
  }

  postMessage() {}

  terminate() {}
}

// The module keeps its worker and what waits for it: every test gets one of its own.
async function runner(name, Worker) {
  started = 0;
  globalThis.Worker = Worker;
  return await import(`../../src/lib/highlight-runner.ts?${name}`);
}

function hasColors(lines) {
  return lines?.some((line) => line.tokens.some((token) => token.color !== null)) === true;
}

test("one worker highlights the blocks of every language", async () => {
  const { highlight } = await runner("languages", CountedWorker);
  const blocks = await Promise.all([
    highlight("const a = 1;", "typescript"),
    highlight("a: 1", "yaml"),
    highlight("let b;", "typescript"),
  ]);
  assert.ok(blocks.every(hasColors));
  assert.deepEqual(
    blocks.map((lines) => lines.flatMap((line) => line.tokens.map((token) => token.text)).join("")),
    ["const a = 1;", "a: 1", "let b;"],
  );
  assert.equal(started, 1);
});

test("a block on which the worker gets stuck stays plain, and a new worker takes the rest", async () => {
  const { highlight } = await runner("stuck", CountedWorker);
  assert.ok(hasColors(await highlight("a { color: red; }", "css")));
  const begin = performance.now();
  // The page keeps running meanwhile: this is what its readers type in.
  let turns = 0;
  const page = setInterval(() => {
    turns += 1;
  }, 10);
  const [stuck, after, other] = await Promise.all([
    highlight(STUCK, "css"),
    highlight("b { color: red; }", "css"),
    highlight("const a = 1;", "typescript"),
  ]);
  clearInterval(page);
  assert.equal(stuck, null);
  assert.ok(hasColors(after));
  assert.ok(hasColors(other));
  assert.equal(started, 2);
  assert.ok(performance.now() - begin >= HIGHLIGHT_TIME_MAX_MS - 1);
  assert.ok(turns > 10, `${turns} turns`);
});

test("after a stuck block with nothing behind it, the next one starts a new worker", async () => {
  const { highlight } = await runner("last", CountedWorker);
  assert.equal(await highlight(STUCK, "css"), null);
  assert.equal(started, 1);
  assert.ok(hasColors(await highlight("b { color: red; }", "css")));
  assert.equal(started, 2);
});

test("a block above the bound does not reach the worker", async () => {
  const { highlight } = await runner("bound", CountedWorker);
  assert.equal(await highlight("a".repeat(HIGHLIGHT_LENGTH_MAX + 1), "typescript"), null);
  assert.equal(started, 0);
});

test("if no worker can be started, every block stays plain", async () => {
  const without = await runner("without", undefined);
  assert.equal(await without.highlight("const a = 1;", "typescript"), null);

  const refused = await runner(
    "refused",
    class {
      constructor() {
        throw new Error("refused");
      }
    },
  );
  assert.equal(await refused.highlight("const a = 1;", "typescript"), null);

  const broken = await runner("broken", BrokenWorker);
  const blocks = await Promise.all([
    broken.highlight("const a = 1;", "typescript"),
    broken.highlight("a: 1", "yaml"),
    broken.highlight("let b;", "typescript"),
  ]);
  assert.deepEqual(blocks, [null, null, null]);
});
