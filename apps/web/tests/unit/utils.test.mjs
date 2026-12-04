import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cn, TEXT_ROLES } from "../../src/lib/utils.ts";

test("eine Schriftrolle bleibt neben einer Textfarbe stehen", () => {
  assert.equal(cn("flex text-caption", "text-success"), "flex text-caption text-success");
  assert.equal(cn("text-label", "text-accent-foreground"), "text-label text-accent-foreground");
});

test("die spätere Rolle und die spätere Farbe gewinnen jeweils für sich", () => {
  assert.equal(cn("text-body text-muted", "text-label"), "text-muted text-label");
  assert.equal(cn("text-label text-muted", "text-danger"), "text-label text-danger");
});

test("cn kennt genau die Schriftrollen aus globals.css", () => {
  const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
  const roles = [...css.matchAll(/^\s*--text-([a-z]+):/gm)].map((match) => match[1]);
  assert.deepEqual([...roles].sort(), [...TEXT_ROLES].sort());
});
