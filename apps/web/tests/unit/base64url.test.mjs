import assert from "node:assert/strict";
import test from "node:test";
import { fromBase64Url, toBase64Url } from "../../src/lib/base64url.ts";

test("base64url becomes bytes and comes back the same", () => {
  assert.deepEqual([...fromBase64Url("BAECAw")], [4, 1, 2, 3]);
  // 0xfb 0xff 0xfe: base64url uses - and _ for these instead of + and /.
  assert.deepEqual([...fromBase64Url("-__-")], [0xfb, 0xff, 0xfe]);
  const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]);
  assert.deepEqual([...fromBase64Url(point.toString("base64url"))], [...point]);
  for (const value of ["BAECAw", "-__-", "BAU", point.toString("base64url")]) {
    assert.equal(toBase64Url(fromBase64Url(value).buffer), value);
  }
  assert.equal(toBase64Url(new ArrayBuffer(0)), "");
});

test("what is not base64url yields nothing", () => {
  for (const value of ["", "BAEC Aw", "BAEC+w", "BAEC/w", "BAECAw==", "A", "ö"]) {
    assert.equal(fromBase64Url(value), null, JSON.stringify(value));
  }
});
