import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NACHO_COLORS, THEME_PRESETS } from "../../src/constants/themes.ts";
import { contrast, formatHex, isHexColor, oklchToRgb, parseHex } from "../../src/lib/color.ts";
import {
  AVATAR_TONES,
  asShown,
  CONTRAST_RULES,
  deriveTheme,
  formatShareCode,
  GLASS_RULES,
  glassOver,
  NACHO,
  NAV_STEPS,
  parseShareCode,
  QUIETER_LINES,
  SELECTED_DISTINCT,
  SURFACE_STEPS,
  sameColors,
  THEME_TOKENS,
  TONE_RULES,
  toneEnd,
} from "../../src/lib/theme.ts";

const css = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");

// Nacho's own value of a token in globals.css, light and dark, as OKLCH (with the alpha of a translucent one).
function nacho(name) {
  const number = "([\\d.]+)";
  const color = `oklch\\(${number} ${number} ${number}(?: / ${number})?\\)`;
  const match = css.match(new RegExp(`^\\s*--${name}: light-dark\\(${color}, ${color}\\);$`, "m"));
  assert.ok(match, `--${name} is missing in globals.css`);
  const values = match.slice(1).map((value) => (value === undefined ? undefined : Number(value)));
  return { light: values.slice(0, 4), dark: values.slice(4) };
}

// The same random sets on every run.
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function randomColors(next) {
  const hex = () =>
    `#${[0, 1, 2]
      .map(() =>
        Math.floor(next() * 256)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  return { navigation: hex(), selected: hex(), accent: hex(), background: hex() };
}

const BLACK = [0, 0, 0];
const WHITE = [1, 1, 1];

function schemeOf(hex) {
  const color = parseHex(hex);
  return contrast(color, BLACK) >= contrast(color, WHITE) ? "light" : "dark";
}

// Everything deriveTheme promises for one set of colors.
function assertReadable(colors) {
  const theme = deriveTheme(colors);
  const label = formatShareCode(colors);
  const color = (token) => parseHex(theme.tokens[token]);
  for (const token of THEME_TOKENS) {
    const value = theme.tokens[token];
    assert.ok(token === "overlay" ? /^#[0-9a-f]{8}$/.test(value) : isHexColor(value), `${token} ${value} (${label})`);
  }
  for (const rule of CONTRAST_RULES) {
    for (const surface of rule.on) {
      const ratio = contrast(color(rule.text), color(surface));
      assert.ok(ratio >= rule.minimum, `${rule.text} on ${surface}: ${ratio.toFixed(2)} < ${rule.minimum} (${label})`);
    }
  }
  for (const rule of GLASS_RULES) {
    for (const under of rule.over) {
      const ratio = contrast(color(rule.text), glassOver(color(rule.glass), color(under)));
      assert.ok(ratio >= rule.minimum, `${rule.text} on glass over ${under}: ${ratio.toFixed(2)} (${label})`);
    }
  }
  for (const rule of TONE_RULES) {
    for (const end of [color(rule.tone), toneEnd(color(rule.tone), color(rule.surface))]) {
      const ratio = contrast(color(rule.text), end);
      assert.ok(ratio >= 4.5, `${rule.text} on ${rule.tone}: ${ratio.toFixed(2)} (${label})`);
    }
  }
  for (const { line, field, on } of QUIETER_LINES) {
    assert.ok(contrast(color(line), color(on)) < contrast(color(field), color(on)), `${line} (${label})`);
  }
  const apart = contrast(color("nav-selected"), color("nav"));
  assert.ok(apart >= SELECTED_DISTINCT, `Selected on Navigation: ${apart.toFixed(2)} (${label})`);
  assert.equal(theme.scheme, schemeOf(colors.background), label);
  assert.equal(theme.navScheme, schemeOf(colors.navigation), label);
  assert.equal(theme.tokens.surface, colors.background.toLowerCase());
  assert.equal(theme.tokens.nav, colors.navigation.toLowerCase());
  assert.equal(theme.tokens.accent, colors.accent.toLowerCase());
  return theme;
}

test("the starting values are Nacho's own from globals.css", () => {
  for (const scheme of ["light", "dark"]) {
    for (const [token, value] of Object.entries(NACHO[scheme].colors)) {
      assert.deepEqual(value, nacho(token)[scheme].slice(0, 3), `${token} (${scheme})`);
    }
    for (const tone of AVATAR_TONES) {
      assert.deepEqual(NACHO[scheme].avatars[tone], nacho(tone)[scheme].slice(0, 3), `${tone} (${scheme})`);
    }
    const overlay = nacho("overlay")[scheme];
    assert.deepEqual(NACHO[scheme].overlay, { color: overlay.slice(0, 3), alpha: overlay[3] });
    assert.deepEqual(NACHO[scheme].background, nacho("background")[scheme].slice(0, 3));
  }
});

test("a theme of one's own sets every color of globals.css that does not refer to another one", () => {
  const own = [...css.matchAll(/^\s*--([a-z0-9-]+): light-dark\(/gm)].map((match) => match[1]);
  const navigation = [...css.matchAll(/^\s*--(nav[a-z0-9-]*): var\(/gm)].map((match) => match[1]);
  assert.deepEqual([...THEME_TOKENS].sort(), [...own, ...navigation].sort());
});

test("the surfaces are spaced like Nacho's own tokens", () => {
  const lightness = (token, scheme) => nacho(token)[scheme][0];
  for (const scheme of ["light", "dark"]) {
    for (const [token, step] of Object.entries(SURFACE_STEPS[scheme])) {
      const expected = lightness(token, scheme) - lightness("surface", scheme);
      assert.ok(Math.abs(step - expected) < 1e-9, `${token} (${scheme})`);
    }
    // In Nacho's own theme the navigation is the background, its rail the sunken surface, and so on.
    const content = {
      "nav-sunken": "sunken",
      "nav-surface": "surface",
      "nav-raised": "surface-raised",
      "nav-border": "border",
      "tint-amber": "tint-amber",
    };
    for (const [token, step] of Object.entries(NAV_STEPS[scheme])) {
      const expected = lightness(content[token], scheme) - lightness("background", scheme);
      assert.ok(Math.abs(step - expected) < 1e-9, `${token} (${scheme})`);
    }
  }
});

test("every preset stays readable and is shown as it is stored", () => {
  for (const preset of THEME_PRESETS) {
    const theme = assertReadable(preset.colors);
    assert.equal(theme.tokens["nav-selected"], preset.colors.selected, preset.id);
  }
});

test("any four colors stay readable", () => {
  const next = random(85);
  for (let round = 0; round < 250; round++) {
    assertReadable(randomColors(next));
  }
});

test("the ends stay readable too: black, white, grays at the turning point, pure colors, four equal colors", () => {
  const colors = ["#000000", "#ffffff", "#757575", "#767676", "#777777", "#787878", "#ff0000", "#00ff00", "#0000ff"];
  for (const first of colors) {
    for (const second of colors) {
      assertReadable({ navigation: first, selected: first, accent: second, background: second });
      assertReadable({ navigation: second, selected: first, accent: first, background: first });
    }
  }
});

test("Background decides whether the theme is light or dark", () => {
  const light = deriveTheme({ navigation: "#3b1a3e", selected: "#6a3a6e", accent: "#d9822b", background: "#ffffff" });
  assert.equal(light.scheme, "light");
  assert.equal(light.navScheme, "dark");
  const dark = deriveTheme({ navigation: "#efe5d3", selected: "#ddc9a6", accent: "#a8641e", background: "#161b22" });
  assert.equal(dark.scheme, "dark");
  assert.equal(dark.navScheme, "light");
});

test("a Selected too close to Navigation moves away from it, and its text follows", () => {
  const colors = { navigation: "#3b1a3e", selected: "#3d1c40", accent: "#d9822b", background: "#ffffff" };
  const theme = assertReadable(colors);
  assert.notEqual(theme.tokens["nav-selected"], colors.selected);
  // A Selected far enough away stays as it is.
  assert.equal(deriveTheme({ ...colors, selected: "#6a3a6e" }).tokens["nav-selected"], "#6a3a6e");
});

test("deriveTheme refuses a color that is not #rrggbb", () => {
  assert.throws(() =>
    deriveTheme({ navigation: "#fff", selected: "#000000", accent: "#000000", background: "#000000" }),
  );
});

test("the share code is the four colors in their order, lower case, without spaces", () => {
  const colors = { navigation: "#1A0F2D", selected: "#1c1c1c", accent: "#6b16ed", background: "#0a0a0a" };
  assert.equal(formatShareCode(colors), "#1a0f2d,#1c1c1c,#6b16ed,#0a0a0a");
});

test("reading a share code accepts upper and lower case and spaces after the commas", () => {
  const expected = { navigation: "#1a0f2d", selected: "#1c1c1c", accent: "#6b16ed", background: "#0a0a0a" };
  assert.deepEqual(parseShareCode("#1a0f2d,#1c1c1c,#6b16ed,#0a0a0a"), expected);
  assert.deepEqual(parseShareCode("#1A0F2D, #1C1C1C,  #6B16ED, #0A0A0A"), expected);
  assert.deepEqual(parseShareCode(" #1a0f2d,#1c1c1c,#6b16ed,#0a0a0a\n"), expected);
  assert.deepEqual(parseShareCode(formatShareCode(expected)), expected);
});

test("a share code with the wrong number of colors or an invalid color reads as nothing", () => {
  for (const text of [
    "",
    "#1a0f2d,#1c1c1c,#6b16ed",
    "#1a0f2d,#1c1c1c,#6b16ed,#0a0a0a,#ffffff",
    "#1a0f2d,#1c1c1c,#6b16ed,",
    "#1a0f2d,#1c1c1c,#6b16ed,#0a0a0g",
    "#1a0f2d,#1c1c1c,#6b16ed,#000",
    "1a0f2d,1c1c1c,6b16ed,0a0a0a",
    "#1a0f2d;#1c1c1c;#6b16ed;#0a0a0a",
  ]) {
    assert.equal(parseShareCode(text), null, text);
  }
});

test("the four colors of Nacho's own light theme are those of globals.css, with surface-raised as Selected", () => {
  const hex = (token) => formatHex(oklchToRgb(nacho(token).light.slice(0, 3)));
  assert.deepEqual(NACHO_COLORS, {
    navigation: hex("background"),
    selected: hex("surface-raised"),
    accent: hex("accent"),
    background: hex("surface"),
  });
  assertReadable(NACHO_COLORS);
});

test("the colors as shown move only a Selected too close to Navigation", () => {
  const shown = asShown(NACHO_COLORS);
  assert.deepEqual({ ...shown, selected: NACHO_COLORS.selected }, NACHO_COLORS);
  assert.ok(contrast(parseHex(shown.selected), parseHex(shown.navigation)) >= SELECTED_DISTINCT);
  for (const preset of THEME_PRESETS) {
    assert.deepEqual(asShown(preset.colors), preset.colors, preset.id);
  }
});

test("two sets are the same colors whatever the case", () => {
  const colors = { navigation: "#1A0F2D", selected: "#1c1c1c", accent: "#6b16ed", background: "#0a0a0a" };
  assert.equal(sameColors(colors, { ...colors, navigation: "#1a0f2d" }), true);
  assert.equal(sameColors(colors, { ...colors, accent: "#6b16ee" }), false);
});

test("there are about nine presets, each with an ID of its own and four colors in lower case", () => {
  assert.ok(THEME_PRESETS.length >= 8 && THEME_PRESETS.length <= 10);
  assert.equal(new Set(THEME_PRESETS.map((preset) => preset.id)).size, THEME_PRESETS.length);
  for (const preset of THEME_PRESETS) {
    assert.deepEqual(Object.keys(preset.colors), ["navigation", "selected", "accent", "background"]);
    for (const value of Object.values(preset.colors)) {
      assert.match(value, /^#[0-9a-f]{6}$/, preset.id);
    }
  }
});
