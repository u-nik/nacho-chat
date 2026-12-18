import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contrast, oklchToRgb, over } from "../../src/lib/color.ts";
import {
  AVATAR_TONES,
  CONTRAST_RULES,
  GLASS_RULES,
  GLASS_SHARE,
  glassOver,
  QUIETER_LINES,
  TONE_RULES,
  TONE_SHARE,
  toneEnd,
} from "../../src/lib/theme.ts";

// The contrasts that DESIGN.md promises, computed from the values in globals.css with the same functions as the colors
// of one's own (src/lib/color.ts): OKLCH → sRGB → luminance (WCAG 2).
const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
const TOKEN =
  /^\s*--([a-z0-9-]+): light-dark\(oklch\(([\d.]+) ([\d.]+) ([\d.]+)\), oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)\);$/gm;
// A token that takes another one's value, such as the navigation's in Nacho's own theme. Only those of :root: the
// utilities reassign tokens for their own elements (nav-scope, nav-current).
const ALIAS = /^\s*--([a-z0-9-]+): var\(--([a-z0-9-]+)\);$/gm;
const root = css.match(/^:root \{$([\s\S]*?)^\}$/m)?.[1] ?? "";

const tokens = { light: {}, dark: {} };
for (const [, name, ...values] of css.matchAll(TOKEN)) {
  const [l1, c1, h1, l2, c2, h2] = values.map(Number);
  tokens.light[name] = oklchToRgb([l1, c1, h1]);
  tokens.dark[name] = oklchToRgb([l2, c2, h2]);
}
for (const [, name, target] of root.matchAll(ALIAS)) {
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

test("a notice on a tint: its text reads on warning/10 and danger/10, the icon of a file card on its slot (DESIGN.md)", () => {
  // A file card that was not checked or is blocked lies on the row, which is surface, or surface-raised while hovered;
  // notices and badges lie on either too. In Nacho's colors; colors of one's own do not guarantee it yet (#115).
  for (const [scheme, values] of Object.entries(tokens)) {
    for (const tone of ["warning", "danger"]) {
      for (const under of ["surface", "surface-raised"]) {
        const card = over(values[tone], 0.1, values[under]);
        for (const text of ["foreground", "muted"]) {
          const ratio = contrast(values[text], card);
          assert.ok(ratio >= 4.5, `${text} on ${tone}/10 over ${under} (${scheme}): ${ratio.toFixed(2)}`);
        }
        // Its border in the tone sets the card apart from the row.
        const border = contrast(values[tone], card);
        assert.ok(border >= 3, `${tone} around ${tone}/10 over ${under} (${scheme}): ${border.toFixed(2)}`);
      }
    }
  }
  // The icon sits on a slot in surface.
  assertContrast("warning", ["surface"], 4.5);
  assertContrast("danger", ["surface"], 4.5);
});

// The value of a plain declaration in globals.css, such as a gradient or a level of opacity.
function declared(name) {
  const match = css.match(new RegExp(`^\\s*--${name}: (.+);$`, "m"));
  assert.ok(match, `--${name} is missing in globals.css`);
  return match[1];
}

test("the shell glows from tint-amber into the navigation's background, and its text reads on both ends", () => {
  assert.equal(
    declared("gradient-shell"),
    "radial-gradient(80% 55% at 0% 0%, var(--tint-amber), transparent), var(--nav)",
  );
  for (const text of ["nav-foreground", "nav-muted"]) {
    assertContrast(text, ["tint-amber", "nav"], 4.5);
  }
});

test("the text on the primary gradient reads at both of its ends (4.5:1)", () => {
  assert.equal(declared("gradient-primary"), "linear-gradient(135deg, var(--accent), var(--accent-hover))");
  assertContrast("accent-foreground", ["accent", "accent-hover"], 4.5);
});

test("the levels of opacity are tokens, and theme.ts computes with the same ones", () => {
  assert.equal(declared("opacity-glass"), `${Math.round(GLASS_SHARE * 100)}%`);
  assert.equal(declared("opacity-tone"), `${Math.round(TONE_SHARE * 100)}%`);
  assert.equal(declared("opacity-flash"), "24%");
  assert.equal(
    declared("color-surface-glass"),
    "color-mix(in oklch, var(--surface) var(--opacity-glass), transparent)",
  );
});

test("text on surface-glass reads over both ends of the shell", () => {
  for (const [scheme, values] of Object.entries(tokens)) {
    for (const rule of GLASS_RULES) {
      for (const under of rule.over) {
        const ratio = contrast(values[rule.text], glassOver(values[rule.glass], values[under]));
        assert.ok(ratio >= rule.minimum, `${rule.text} on glass over ${under} (${scheme}): ${ratio.toFixed(2)}`);
      }
    }
  }
});

test("the initials read on both ends of every avatar tone, in the content and in the navigation", () => {
  assert.equal(AVATAR_TONES.length, 6);
  // The gradient that toneEnd computes: from the tone to the tone mixed with the surface, with the text in foreground;
  // the navigation sets both for itself, its current entry leaves them alone.
  const tone = css.match(/@utility avatar-tone \{\s*background-image: ([^;]+);[\s\S]*?\n {2}color: ([^;]+);/);
  assert.ok(tone, "@utility avatar-tone is missing in globals.css");
  assert.equal(
    tone[1].replace(/\s+/g, " "),
    "linear-gradient( 150deg, var(--tone), color-mix(in oklch, var(--tone) var(--opacity-tone), var(--avatar-under)) )",
  );
  assert.equal(tone[2], "var(--avatar-text)");
  assert.equal(declared("avatar-under"), "var(--surface)");
  assert.equal(declared("avatar-text"), "var(--foreground)");
  for (const [scheme, values] of Object.entries(tokens)) {
    for (const rule of TONE_RULES) {
      const tone = values[rule.tone];
      assert.ok(tone, `${rule.tone} is missing in globals.css`);
      for (const [end, color] of [
        ["tone", tone],
        ["mix", toneEnd(tone, values[rule.surface])],
      ]) {
        const ratio = contrast(values[rule.text], color);
        assert.ok(ratio >= 4.5, `${rule.text} on ${rule.tone} (${end}, ${scheme}): ${ratio.toFixed(2)}`);
      }
    }
  }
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
    // The current entry floats on the navigation as a surface of its own.
    "nav-selected": "surface",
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
    ...Object.fromEntries(AVATAR_TONES.map((tone) => [`nav-${tone}`, tone])),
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
    [...block[1].matchAll(/^\s*([a-z0-9-]+): ([^;]+);$/gm)].map(([, property, value]) => [property, value]),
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
    ...Object.fromEntries(AVATAR_TONES.map((tone) => [`--${tone}`, `var(--nav-${tone})`])),
    // The current entry leaves these alone: the initials on an avatar's tone stay readable there.
    "--avatar-text": "var(--nav-foreground)",
    "--avatar-under": "var(--nav-surface)",
  });
  assert.deepEqual(utility("nav-current"), {
    "background-color": "var(--nav-selected)",
    color: "var(--nav-selected-foreground)",
    "box-shadow": "var(--shadow-raised)",
    "--surface": "var(--nav-selected)",
    "--surface-raised": "var(--nav-selected)",
    "--foreground": "var(--nav-selected-foreground)",
    "--muted": "var(--nav-selected-muted)",
    "--danger": "var(--nav-selected-danger)",
    "--success": "var(--nav-selected-success)",
    "--warning": "var(--nav-selected-warning)",
  });
});

test("the three looks of a button in a message read in light and dark: plain, primary and danger (4.5:1)", () => {
  // plain is the variant secondary: foreground on surface, also hovered on surface-raised.
  assertContrast("foreground", ["surface", "surface-raised"], 4.5);
  assertContrast("accent-foreground", ["accent", "accent-hover"], 4.5);
  assertContrast("danger-foreground", ["danger", "danger-hover"], 4.5);
  // The line that stands in their place once they are decided, expired or closed, on the row and on its hover.
  assertContrast("foreground", ["background", "surface-raised"], 4.5);
  assertContrast("muted", ["background", "surface-raised"], 4.5);
});
