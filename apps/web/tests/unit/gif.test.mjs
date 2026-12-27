import assert from "node:assert/strict";
import test from "node:test";
import { gifShape } from "../../src/lib/gif.ts";
import { gif } from "./support/gif.mjs";

test("a GIF tells its canvas and its frames from its blocks", () => {
  assert.deepEqual(gifShape(gif({ width: 300, height: 2, frames: 3 }), 100), { width: 300, height: 2, frames: 3 });
  assert.deepEqual(gifShape(gif({ frames: 1 }), 100), { width: 8, height: 8, frames: 1 });
  assert.deepEqual(gifShape(gif({ frames: 0 }), 100), { width: 8, height: 8, frames: 0 });
  const old = gif();
  old.set(Buffer.from("GIF87a"));
  assert.equal(gifShape(old, 100)?.frames, 2);
});

test("frames are counted only as far as asked", () => {
  assert.equal(gifShape(gif({ frames: 50 }), 2)?.frames, 2);
});

test("colours of a frame and blocks before the frames are passed over", () => {
  const plain = [...gif({ frames: 1 })];
  // An application asks for repetition right behind the canvas (19 bytes with its palette).
  const repeating = [0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0];
  assert.equal(gifShape(new Uint8Array([...plain.slice(0, 19), ...repeating, ...plain.slice(19)]), 9)?.frames, 1);
  // The frame brings four colours of its own, which read as a descriptor.
  const at = plain.indexOf(0x2c);
  const fields = plain.with(at + 9, 0x81);
  const colours = Array(12).fill(0x2c);
  assert.equal(
    gifShape(new Uint8Array([...fields.slice(0, at + 10), ...colours, ...fields.slice(at + 10)]), 9)?.frames,
    1,
  );
});

test("a file that ends early counts what is there, wherever it ends", () => {
  const whole = gif({ frames: 2 });
  const counts = Array.from({ length: whole.length }, (_, end) => gifShape(whole.subarray(0, end), 9)?.frames ?? null);
  assert.deepEqual([...new Set(counts)], [null, 0, 1, 2]);
  assert.deepEqual(
    counts,
    counts.toSorted((a, b) => (a ?? -1) - (b ?? -1)),
  );
});

test("what is no GIF has no shape", () => {
  for (const data of [
    [],
    [1, 2, 3],
    [...Buffer.from("GIF89a")],
    [...Buffer.from("\x89PNG\r\n\x1a\n and more of it")],
  ]) {
    assert.equal(gifShape(new Uint8Array(data), 9), null);
  }
});
