import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { animationLimits, fitInBox, isOpaque, squareCrop } from "../../src/lib/picture.ts";
import { gif } from "./support/gif.mjs";

test("the crop is the center of the image, as wide as its short side", () => {
  assert.deepEqual(squareCrop(900, 300), { left: 300, top: 0, edge: 300, size: LIMITS.pictureSide });
  assert.deepEqual(squareCrop(300, 901), { left: 0, top: 300, edge: 300, size: LIMITS.pictureSide });
  assert.deepEqual(squareCrop(1000, 1000), { left: 0, top: 0, edge: 1000, size: LIMITS.pictureSide });
});

test("a small image keeps its size and is not scaled up", () => {
  assert.deepEqual(squareCrop(60, 40), { left: 10, top: 0, edge: 40, size: 40 });
  assert.deepEqual(squareCrop(1, 1), { left: 0, top: 0, edge: 1, size: 1 });
});

test("what the client sends stays below what the server reads per side", () => {
  const crop = squareCrop(8000, 6000);
  assert.ok(crop !== null && crop.size <= LIMITS.pictureSourceSide);
});

test("an image without area yields no crop", () => {
  for (const [width, height] of [
    [0, 10],
    [10, 0],
    [Number.NaN, 10],
    [10, Number.POSITIVE_INFINITY],
  ]) {
    assert.equal(squareCrop(width, height), null);
  }
});

test("an image is opaque only if every pixel is", () => {
  assert.equal(isOpaque(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255])), true);
  assert.equal(isOpaque(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 254])), false);
  assert.equal(isOpaque(new Uint8ClampedArray([255, 255, 255, 0])), false);
  assert.equal(isOpaque(new Uint8ClampedArray([])), true);
});

test("the picture of an emoji fits the box with its proportions; a smaller one keeps its size", () => {
  assert.deepEqual(fitInBox(400, 200, 128), { width: 128, height: 64 });
  assert.deepEqual(fitInBox(100, 500, 128), { width: 26, height: 128 });
  assert.deepEqual(fitInBox(32, 24, 128), { width: 32, height: 24 });
  assert.deepEqual(fitInBox(10000, 1, 128), { width: 128, height: 1 });
  assert.equal(fitInBox(0, 10, 128), null);
  assert.equal(fitInBox(Number.NaN, 10, 128), null);
});

test("only a GIF of more than one frame is an animation", () => {
  assert.equal(animationLimits(gif({ frames: 1, width: 1000 })), null);
  assert.equal(animationLimits(new Uint8Array(Buffer.from("\x89PNG\r\n\x1a\n and more of it"))), null);
  assert.deepEqual(animationLimits(gif({ frames: 2 })), []);
});

test("an animation moves up to each limit, and above it hears which one it is", () => {
  const { customEmojiBytes: bytes, customEmojiSide: side, customEmojiFrames: frames } = LIMITS;
  assert.deepEqual(animationLimits(gif({ frames, width: side, height: side, bytes })), []);
  assert.deepEqual(animationLimits(gif({ bytes: bytes + 1 })), ["bytes"]);
  assert.deepEqual(animationLimits(gif({ width: side + 1 })), ["side"]);
  assert.deepEqual(animationLimits(gif({ height: side + 1 })), ["side"]);
  assert.deepEqual(animationLimits(gif({ frames: frames + 1 })), ["frames"]);
  assert.deepEqual(animationLimits(gif({ frames: frames * 2, width: side * 2, bytes: bytes * 2 })), [
    "bytes",
    "side",
    "frames",
  ]);
});
