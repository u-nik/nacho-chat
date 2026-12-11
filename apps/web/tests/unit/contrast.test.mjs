import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The contrasts that DESIGN.md promises, computed from the values in globals.css: OKLCH → linear sRGB → luminance
// (WCAG 2).
const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
const TOKEN =
  /^\s*--([a-z-]+): light-dark\(oklch\(([\d.]+) ([\d.]+) ([\d.]+)\), oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)\);$/gm;

const tokens = { light: {}, dark: {} };
for (const [, name, ...values] of css.matchAll(TOKEN)) {
  const [l1, c1, h1, l2, c2, h2] = values.map(Number);
  tokens.light[name] = [l1, c1, h1];
  tokens.dark[name] = [l2, c2, h2];
}

function luminance([lightness, chroma, hue]) {
  const angle = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (value) => Math.min(1, Math.max(0, value));
  const red = clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const green = clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const blue = clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first, second) {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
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
  assert.equal(Math.round(contrast([1, 0, 0], [0, 0, 0])), 21);
  assert.equal(contrast([0.5, 0.1, 30], [0.5, 0.1, 30]), 1);
});

test("the border of input fields stands out from all surfaces they sit on and in (3:1)", () => {
  assertContrast("control", ["background", "surface", "surface-raised"], 3);
});

test("a switched-off switch is recognizable: the track against the surfaces, the thumb against the track (3:1)", () => {
  assertContrast("muted", ["background", "surface", "surface-raised"], 3);
});

test("text reaches 4.5:1 on all surfaces", () => {
  assertContrast("foreground", ["background", "surface", "surface-raised", "sunken"], 4.5);
  assertContrast("muted", ["background", "surface", "surface-raised", "sunken"], 4.5);
  assertContrast("accent-foreground", ["accent"], 4.5);
  assertContrast("danger-foreground", ["danger"], 4.5);
});

test("the sign-in pages: an error as text on the card, the primary button's text across its gradient (4.5:1)", () => {
  assertContrast("danger", ["surface"], 4.5);
  assertContrast("accent-foreground", ["accent", "accent-hover"], 4.5);
});

test("the line between surfaces is deliberately quieter than the border of an input field", () => {
  for (const values of Object.values(tokens)) {
    assert.ok(contrast(values.border, values.surface) < contrast(values.control, values.surface));
  }
});

test("the syntax highlighting colors reach 4.5:1 on the background of a code block", () => {
  const colors = [
    "code-token-keyword",
    "code-token-string",
    "code-token-string-expression",
    "code-token-constant",
    "code-token-function",
    "code-token-inserted",
    "code-token-deleted",
    "code-token-changed",
    // A link in code (`--code-token-link`) uses the color of the focus ring.
    "focus",
  ];
  for (const color of colors) {
    assertContrast(color, ["surface-raised"], 4.5);
  }
});
