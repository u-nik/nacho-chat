import assert from "node:assert/strict";
import test from "node:test";
import * as z from "../../src/lib/schema.ts";

test("zod does not try eval: the CSP would report even the attempt as a violation", () => {
  assert.equal(z.config().jitless, true);
});

test("the module passes zod through completely", () => {
  const schema = z.object({ build: z.string().min(1) });
  assert.deepEqual(schema.parse({ build: "x" }), { build: "x" });
  assert.equal(schema.safeParse({ build: "" }).success, false);
});
