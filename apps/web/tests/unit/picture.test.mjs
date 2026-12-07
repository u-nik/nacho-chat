import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import { isOpaque, squareCrop } from "../../src/lib/picture.ts";

test("der Ausschnitt ist die Mitte des Bildes, so breit wie seine kurze Seite", () => {
  assert.deepEqual(squareCrop(900, 300), { left: 300, top: 0, edge: 300, size: LIMITS.pictureSide });
  assert.deepEqual(squareCrop(300, 901), { left: 0, top: 300, edge: 300, size: LIMITS.pictureSide });
  assert.deepEqual(squareCrop(1000, 1000), { left: 0, top: 0, edge: 1000, size: LIMITS.pictureSide });
});

test("ein kleines Bild behält seine Größe und wird nicht aufgeblasen", () => {
  assert.deepEqual(squareCrop(60, 40), { left: 10, top: 0, edge: 40, size: 40 });
  assert.deepEqual(squareCrop(1, 1), { left: 0, top: 0, edge: 1, size: 1 });
});

test("was der Client schickt, bleibt unter dem, was der Server je Seite liest", () => {
  const crop = squareCrop(8000, 6000);
  assert.ok(crop !== null && crop.size <= LIMITS.pictureSourceSide);
});

test("ein Bild ohne Fläche ergibt keinen Ausschnitt", () => {
  for (const [width, height] of [
    [0, 10],
    [10, 0],
    [Number.NaN, 10],
    [10, Number.POSITIVE_INFINITY],
  ]) {
    assert.equal(squareCrop(width, height), null);
  }
});

test("deckend ist ein Bild nur, wenn es jedes Pixel ist", () => {
  assert.equal(isOpaque(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255])), true);
  assert.equal(isOpaque(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 254])), false);
  assert.equal(isOpaque(new Uint8ClampedArray([255, 255, 255, 0])), false);
  assert.equal(isOpaque(new Uint8ClampedArray([])), true);
});
