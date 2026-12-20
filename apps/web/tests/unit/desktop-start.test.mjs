import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The first-run screen of the desktop app is a page of the app and cannot load globals.css, so it repeats the tokens it
// uses as fixed values (apps/desktop/src/start.css, DESIGN.md). Each value names its source token in a comment; this
// test holds them to globals.css, as keycloak-theme.test.mjs does for the sign-in pages.
const globals = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
const start = readFileSync(new URL("../../../desktop/src/start.css", import.meta.url), "utf8");

// The colors the screen repeats, in light and dark (DESIGN.md).
const COLORS = [
  "background",
  "surface",
  "surface-raised",
  "foreground",
  "muted",
  "border",
  "control",
  "accent",
  "accent-hover",
  "accent-foreground",
  "danger",
  "focus",
];

const colors = { light: {}, dark: {} };
for (const [, name, light, dark] of globals.matchAll(
  /^\s*--([a-z0-9-]+): light-dark\((oklch\([^)]*\)), (oklch\([^)]*\))\);$/gm,
)) {
  colors.light[name] ??= light;
  colors.dark[name] ??= dark;
}
const plain = {};
for (const [, name, value] of globals.matchAll(/^\s*--([a-z0-9-]+): (?!light-dark\()(.+);$/gm)) {
  plain[name] ??= value;
}

function block(opening, closing) {
  const begin = start.indexOf(opening);
  assert.ok(begin >= 0, `start.css has no block ${opening.trim()}`);
  const body = start.slice(begin, start.indexOf(closing, begin));
  const entries = {};
  // The formatter may break a long value over lines.
  for (const [, name, value, source] of body.matchAll(/^\s*--([a-z0-9-]+):\s+([^;]+); \/\* --([a-z0-9-]+) \*\/$/gm)) {
    entries[name] = { value: value.replace(/\s+/g, " "), source };
  }
  return entries;
}
const light = block("\n:root {\n", "\n}\n");
const dark = block("@media (prefers-color-scheme: dark) {\n  :root {\n", "\n  }\n");

test("the screen repeats every color DESIGN.md names, in light and in dark", () => {
  for (const name of COLORS) {
    assert.ok(light[name], `--${name} is missing in :root`);
    assert.ok(dark[name], `--${name} is missing in the dark block`);
  }
});

test("the logo of the screen is the web client's", () => {
  const logo = readFileSync(new URL("../../../desktop/src/nacho.svg", import.meta.url));
  assert.ok(logo.equals(readFileSync(new URL("../../public/favicon.svg", import.meta.url))));
});

test("each repeated value names its own token as the source", () => {
  assert.ok(Object.keys(light).length > 0);
  for (const [name, { source }] of [...Object.entries(light), ...Object.entries(dark)]) {
    assert.equal(source, name, `--${name} names --${source}`);
  }
});

test("the light values and the others are those of globals.css", () => {
  for (const [name, { value }] of Object.entries(light)) {
    const expected = colors.light[name] ?? plain[name];
    assert.ok(expected !== undefined, `--${name} is not in globals.css`);
    assert.equal(value, expected, `--${name}`);
  }
});

test("the dark values are those of globals.css, for every color of the light block", () => {
  for (const [name, { value }] of Object.entries(dark)) {
    assert.equal(value, colors.dark[name], `--${name} (dark)`);
  }
  const lightColors = Object.keys(light).filter((name) => name in colors.light);
  assert.deepEqual(Object.keys(dark).sort(), lightColors.sort());
});

test("the page uses only tokens it repeats", () => {
  for (const [, name] of start.matchAll(/var\(--([a-z0-9-]+)\)/g)) {
    assert.ok(name in light, `--${name} is used but not repeated`);
  }
});
