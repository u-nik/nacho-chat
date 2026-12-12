import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cn, SPACINGS, TEXT_ROLES } from "../../src/lib/utils.ts";

test("a type role stays next to a text color", () => {
  assert.equal(cn("flex text-caption", "text-success"), "flex text-caption text-success");
  assert.equal(cn("text-label", "text-accent-foreground"), "text-label text-accent-foreground");
});

test("the later role and the later color each win on their own", () => {
  assert.equal(cn("text-body text-muted", "text-label"), "text-muted text-label");
  assert.equal(cn("text-label text-muted", "text-danger"), "text-label text-danger");
});

test("cn knows exactly the type roles from globals.css", () => {
  const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
  const roles = [...css.matchAll(/^\s*--text-([a-z]+):/gm)].map((match) => match[1]);
  assert.deepEqual([...roles].sort(), [...TEXT_ROLES].sort());
});

test("a size from globals.css gives way to a later one of the same kind", () => {
  assert.equal(cn("min-h-9 pointer-coarse:min-h-touch", "pointer-coarse:min-h-12"), "min-h-9 pointer-coarse:min-h-12");
  assert.equal(cn("pointer-coarse:size-touch", "pointer-coarse:size-12"), "pointer-coarse:size-12");
  assert.equal(cn("min-h-9", "pointer-coarse:min-h-touch"), "min-h-9 pointer-coarse:min-h-touch");
});

test("cn knows exactly the sizes from globals.css", () => {
  const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
  const sizes = [...css.matchAll(/^\s*--spacing-([a-z]+):/gm)].map((match) => match[1]);
  assert.deepEqual([...sizes].sort(), [...SPACINGS].sort());
});
