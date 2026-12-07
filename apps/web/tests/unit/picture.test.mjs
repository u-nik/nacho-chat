import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { isOpaque, squareCrop } from "../../src/lib/picture.ts";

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
