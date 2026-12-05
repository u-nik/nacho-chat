import assert from "node:assert/strict";
import test from "node:test";
import * as z from "../../src/lib/schema.ts";

test("zod probiert kein eval aus: Die CSP würde schon den Versuch als Verletzung melden", () => {
  assert.equal(z.config().jitless, true);
});

test("das Modul reicht zod vollständig durch", () => {
  const schema = z.object({ build: z.string().min(1) });
  assert.deepEqual(schema.parse({ build: "x" }), { build: "x" });
  assert.equal(schema.safeParse({ build: "" }).success, false);
});
