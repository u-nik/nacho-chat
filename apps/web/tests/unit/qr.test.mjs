import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "uqr";
import { qrOutline } from "../../src/lib/qr.ts";

const ADDRESS = "otpauth://totp/Nacho:anna%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Nacho";

// The modules the outline paints, read back from its rectangles.
function painted(outline) {
  const grid = Array.from({ length: outline.size }, () => Array(outline.size).fill(false));
  for (const [, x, y, width] of outline.path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let column = Number(x); column < Number(x) + Number(width); column++) {
      assert.equal(grid[Number(y)][column], false, "no module is painted twice");
      grid[Number(y)][column] = true;
    }
  }
  return grid;
}

test("the outline paints exactly the dark modules of the code", () => {
  const outline = qrOutline(ADDRESS);
  const { data, size } = encode(ADDRESS, { ecc: "M", border: 4 });
  assert.equal(outline.size, size);
  assert.deepEqual(painted(outline), data);
});

test("the quiet zone stays light and the finder pattern starts inside it", () => {
  const outline = qrOutline(ADDRESS);
  const grid = painted(outline);
  for (let index = 0; index < outline.size; index++) {
    for (const ring of [0, 1, 2, 3]) {
      assert.equal(grid[ring][index], false);
      assert.equal(grid[index][ring], false);
      assert.equal(grid[outline.size - 1 - ring][index], false);
      assert.equal(grid[index][outline.size - 1 - ring], false);
    }
  }
  assert.ok(outline.path.startsWith("M4 4h7v1h-7z"));
});
