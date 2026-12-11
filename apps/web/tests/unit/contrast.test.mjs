import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contrast, oklchToRgb } from "../../src/lib/color.ts";
import { CONTRAST_RULES, QUIETER_LINES } from "../../src/lib/theme.ts";

// The contrasts that DESIGN.md promises, computed from the values in globals.css with the same functions as the colors
// of one's own (src/lib/color.ts): OKLCH → sRGB → luminance (WCAG 2).
const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
const TOKEN =
  /^\s*--([a-z-]+): light-dark\(oklch\(([\d.]+) ([\d.]+) ([\d.]+)\), oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)\);$/gm;
// A token that takes another one's value, such as the navigation's in Nacho's own theme.
const ALIAS = /^\s*--([a-z-]+): var\(--([a-z-]+)\);$/gm;

const tokens = { light: {}, dark: {} };
for (const [, name, ...values] of css.matchAll(TOKEN)) {
  const [l1, c1, h1, l2, c2, h2] = values.map(Number);
  tokens.light[name] = oklchToRgb([l1, c1, h1]);
  tokens.dark[name] = oklchToRgb([l2, c2, h2]);
}
for (const [, name, target] of css.matchAll(ALIAS)) {
  for (const values of Object.values(tokens)) {
    if (values[target] !== undefined) {
      values[name] = values[target];
    }
  }
}

function assertContrast(foreground, backgrounds, minimum) {
  for (const [scheme, values] of Object.entries(tokens)) {
    for (const background of backgrounds) {
      assert.ok(values[foreground] && values[background], `${foreground} or ${background} is missing in globals.css`);
      const ratio = contrast(values[foreground], values[background]);
      assert.ok(ratio >= minimum, `${foreground} on ${background} (${scheme}): ${ratio.toFixed(2)} < ${minimum}`);
    }
  }
}

test("the calculation is right at the known ends: white on black is 21:1", () => {
  assert.equal(Math.round(contrast(oklchToRgb([1, 0, 0]), oklchToRgb([0, 0, 0]))), 21);
  assert.equal(contrast(oklchToRgb([0.5, 0.1, 30]), oklchToRgb([0.5, 0.1, 30])), 1);
});

test("a switched-off switch is recognizable: the track against the surfaces, the thumb against the track (3:1)", () => {
  assertContrast("muted", ["background", "surface", "surface-raised"], 3);
});

test("every pair of the contrast table reaches its minimum, the navigation's included", () => {
  for (const rule of CONTRAST_RULES) {
    assertContrast(rule.text, rule.on, rule.minimum);
  }
});

test("the sign-in pages: an error as text on the card, the primary button's text across its gradient (4.5:1)", () => {
  assertContrast("danger", ["surface"], 4.5);
  assertContrast("accent-foreground", ["accent", "accent-hover"], 4.5);
});

test("the line between surfaces is deliberately quieter than the border of an input field", () => {
  for (const values of Object.values(tokens)) {
    for (const { line, field, on } of QUIETER_LINES) {
      assert.ok(contrast(values[line], values[on]) < contrast(values[field], values[on]), `${line} on ${on}`);
    }
  }
});

test("in Nacho's own theme the navigation has the colors of the content", () => {
  const navigation = {
    nav: "background",
    "nav-sunken": "sunken",
    "nav-surface": "surface",
    "nav-raised": "surface-raised",
    "nav-selected": "surface-raised",
    "nav-selected-foreground": "foreground",
    "nav-selected-muted": "muted",
    "nav-selected-danger": "danger",
    "nav-selected-success": "success",
    "nav-selected-warning": "warning",
    "nav-foreground": "foreground",
    "nav-muted": "muted",
    "nav-border": "border",
    "nav-control": "control",
    "nav-focus": "focus",
    "nav-danger": "danger",
    "nav-success": "success",
    "nav-warning": "warning",
  };
  for (const values of Object.values(tokens)) {
    for (const [token, content] of Object.entries(navigation)) {
      assert.deepEqual(values[token], values[content], token);
    }
  }
});

// The declarations of a utility in globals.css, as name → value, without the rules nested in it.
function utility(name) {
  const block = css.match(new RegExp(`@utility ${name} \\{([^{}]*)`));
  assert.ok(block, `@utility ${name} is missing in globals.css`);
  return Object.fromEntries(
    [...block[1].matchAll(/^\s*([a-z-]+): ([^;]+);$/gm)].map(([, property, value]) => [property, value]),
  );
}

test("inside the navigation the ordinary tokens take its colors, and inside its current entry those of Selected", () => {
  assert.deepEqual(utility("nav-scope"), {
    color: "var(--foreground)",
    "--background": "var(--nav)",
    "--sunken": "var(--nav-sunken)",
    "--surface": "var(--nav-surface)",
    "--surface-raised": "var(--nav-raised)",
    "--foreground": "var(--nav-foreground)",
    "--muted": "var(--nav-muted)",
    "--border": "var(--nav-border)",
    "--control": "var(--nav-control)",
    "--focus": "var(--nav-focus)",
    "--danger": "var(--nav-danger)",
    "--success": "var(--nav-success)",
    "--warning": "var(--nav-warning)",
  });
  assert.deepEqual(utility("nav-current"), {
    "background-color": "var(--nav-selected)",
    color: "var(--nav-selected-foreground)",
    "--surface-raised": "var(--nav-selected)",
    "--foreground": "var(--nav-selected-foreground)",
    "--muted": "var(--nav-selected-muted)",
    "--danger": "var(--nav-selected-danger)",
    "--success": "var(--nav-selected-success)",
    "--warning": "var(--nav-selected-warning)",
  });
});
