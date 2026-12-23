import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_TIME_MAX_MS } from "../../src/constants/chat.ts";
import { WebWorker } from "./support/web-worker.mjs";

// One regular expression of CSS runs for seconds on sixty characters of this, and every two more double that.
const STUCK = "a\\".repeat(40);

let started = 0;
// What the page sent to its workers, in this order.
let sent = [];

class CountedWorker extends WebWorker {
  constructor(url) {
    super(url);
    started += 1;
  }

  postMessage(message) {
    sent.push(message);
    super.postMessage(message);
  }
}

class BrokenWorker {
  constructor() {
    // The browser gives no reason when it cannot load the file.
    queueMicrotask(() => this.onerror?.({}));
  }

  postMessage() {}

  terminate() {}
}

// The module keeps its worker and what waits for it: every test gets one of its own.
async function runner(name, Worker) {
  started = 0;
  sent = [];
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
  const expensive = highlight(STUCK, "css");
  while (sent.at(-1).code !== STUCK) {
    await setImmediate();
  }
  const [stuck, after, other] = await Promise.all([
    expensive,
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

test("the block asked for last comes first: a backlog holds up nobody who has moved on", async () => {
  const { highlight } = await runner("order", CountedWorker);
  assert.ok(hasColors(await highlight("a { color: red; }", "css")));
  sent = [];
  const codes = [1, 2, 3, 4].map((number) => `a { margin: ${number}px; }`);
  await Promise.all(codes.map((code) => highlight(code, "css")));
  // The first one started at once, while nothing else was waiting.
  assert.deepEqual(
    sent.map((message) => message.code),
    [codes[0], codes[3], codes[2], codes[1]],
  );
});

test("text outside Latin-1 is prepared for on its own, and only once it comes", async () => {
  const { highlight } = await runner("wide", CountedWorker);
  const codes = ["// a - b", "// ä", "// a \u2014 b", "// \u{1f680}", "let c;"];
  for (const code of codes) {
    assert.ok(hasColors(await highlight(code, "typescript")), code);
  }
  assert.deepEqual(
    sent.map((message) => (message.type === "language" ? `language ${message.wide}` : message.code)),
    ["language false", codes[0], codes[1], "language true", codes[2], codes[3], codes[4]],
  );
  // A wide block has narrow lines too: in a new language it needs both.
  sent = [];
  assert.ok(hasColors(await highlight("# a \u2014 b\na: 1", "yaml")));
  assert.deepEqual(
    sent.map((message) => message.wide),
    [false, true, undefined],
  );
});

test("if no worker can be started, the blocks stay plain, and the next one tries again", async () => {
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
  await assert.rejects(refused.highlight("const a = 1;", "typescript"), /refused/);

  const broken = await runner("broken", BrokenWorker);
  const blocks = await Promise.allSettled([
    broken.highlight("const a = 1;", "typescript"),
    broken.highlight("a: 1", "yaml"),
    broken.highlight("let b;", "typescript"),
  ]);
  for (const block of blocks) {
    assert.equal(block.status, "rejected");
    assert.match(String(block.reason), /did not load/);
  }
  globalThis.Worker = CountedWorker;
  assert.ok(hasColors(await broken.highlight("const a = 1;", "typescript")));
});
