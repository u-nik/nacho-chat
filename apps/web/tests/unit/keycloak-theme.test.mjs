import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Keycloak serves the sign-in pages and cannot load globals.css, so their theme repeats the tokens as fixed values
// (docs/specification.md 5.3, DESIGN.md). Each value names its source token in a comment; this test holds them to
// globals.css, so that a token changed here does not leave the sign-in pages behind.
const globals = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
const themeDir = new URL("../../../keycloak/themes/nacho/login/resources/", import.meta.url);
const theme = readFileSync(new URL("css/nacho.css", themeDir), "utf8");

// The tokens the theme repeats, in light and dark.
const REPEATED = [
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
  "tint-amber",
  "avatar-1",
  "avatar-2",
];
// Tokens of the new look that globals.css does not have yet. The theme carries the design's values until then; as soon
// as globals.css has one, it is compared like every other.
const NOT_YET_IN_GLOBALS = new Set(["tint-amber", "avatar-1", "avatar-2"]);

const colors = { light: {}, dark: {} };
for (const [, name, light, dark] of globals.matchAll(
  /^\s*--([a-z0-9-]+): light-dark\((oklch\([^)]*\)), (oklch\([^)]*\))\);$/gm,
)) {
  colors.light[name] = light;
  colors.dark[name] = dark;
}
const plain = {};
for (const [, name, value] of globals.matchAll(/^\s*--([a-z0-9-]+): (?!light-dark\()(.+);$/gm)) {
  plain[name] = value;
}

function block(selector) {
  const start = theme.indexOf(`\n${selector} {\n`);
  assert.ok(start >= 0, `nacho.css has no block ${selector}`);
  const body = theme.slice(start, theme.indexOf("\n}\n", start));
  const entries = {};
  for (const [, name, value, source] of body.matchAll(/^\s*--nacho-([a-z0-9-]+): (.+); \/\* --([a-z0-9-]+) \*\/$/gm)) {
    entries[name] = { value, source };
  }
  return entries;
}
const light = block(":root");
const dark = block(":root.pf-v5-theme-dark");

test("the theme repeats every token of the new look, in light and in dark", () => {
  for (const name of REPEATED) {
    assert.ok(light[name], `--nacho-${name} is missing in :root`);
    assert.ok(dark[name], `--nacho-${name} is missing in :root.pf-v5-theme-dark`);
  }
  assert.deepEqual(Object.keys(dark).sort(), REPEATED.toSorted());
});

test("each repeated value names its own token as the source", () => {
  for (const [name, { source }] of [...Object.entries(light), ...Object.entries(dark)]) {
    assert.equal(source, name, `--nacho-${name} names --${source}`);
  }
});

test("the light values are those of globals.css", () => {
  for (const [name, { value }] of Object.entries(light)) {
    if (name in colors.light) {
      assert.equal(value, colors.light[name], `--nacho-${name} (light)`);
    } else if (name in plain) {
      assert.equal(value, plain[name], `--nacho-${name}`);
    } else {
      assert.ok(NOT_YET_IN_GLOBALS.has(name), `--${name} is not in globals.css`);
    }
  }
});

test("the dark values are those of globals.css", () => {
  for (const [name, { value }] of Object.entries(dark)) {
    if (name in colors.dark) {
      assert.equal(value, colors.dark[name], `--nacho-${name} (dark)`);
    } else {
      assert.ok(NOT_YET_IN_GLOBALS.has(name), `--${name} is not in globals.css`);
    }
  }
});

test("the logo above the card is the app's", () => {
  const favicon = readFileSync(new URL("../../public/favicon.svg", import.meta.url));
  assert.deepEqual(readFileSync(new URL("img/logo.svg", themeDir)), favicon);
});
