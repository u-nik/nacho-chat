import type { ThemeColors } from "../types/index.ts";
import {
  contrast,
  eachChannel,
  fitToGamut,
  formatHex,
  isHexColor,
  luminance,
  mixOklch,
  type Oklch,
  oklchToRgb,
  over,
  parseHex,
  type Rgb,
  rgbToOklch,
} from "./color.ts";

// Colors of one's own (DESIGN.md): every token from four colors, so that the contrast table holds for any choice.

// Whether a surface, and with it the text on it, is light or dark.
export type LightOrDark = "light" | "dark";

// The order of the share code and of the dialog.
export const THEME_COLOR_KEYS = ["navigation", "selected", "accent", "background"] as const;

// The tones of initials avatars and Space icons (avatarTone), and the navigation's own, on which its text reads.
export const AVATAR_TONES = ["avatar-1", "avatar-2", "avatar-3", "avatar-4", "avatar-5", "avatar-6"] as const;
export const NAV_AVATAR_TONES = [
  "nav-avatar-1",
  "nav-avatar-2",
  "nav-avatar-3",
  "nav-avatar-4",
  "nav-avatar-5",
  "nav-avatar-6",
] as const;

type AvatarToneToken = (typeof AVATAR_TONES)[number];

// The tokens of globals.css that a theme of one's own sets; everything else there refers to these.
export const THEME_TOKENS = [
  "background",
  "surface",
  "surface-raised",
  "sunken",
  "overlay",
  "foreground",
  "muted",
  "border",
  "control",
  "accent",
  "accent-hover",
  "accent-foreground",
  "danger",
  "danger-hover",
  "danger-foreground",
  "success",
  "warning",
  "focus",
  "tint-amber",
  ...AVATAR_TONES,
  "code-token-keyword",
  "code-token-string",
  "code-token-string-expression",
  "code-token-constant",
  "code-token-function",
  "code-token-inserted",
  "code-token-deleted",
  "code-token-changed",
  "nav",
  "nav-sunken",
  "nav-surface",
  "nav-raised",
  "nav-selected",
  "nav-selected-foreground",
  "nav-selected-muted",
  "nav-selected-danger",
  "nav-selected-success",
  "nav-selected-warning",
  "nav-foreground",
  "nav-muted",
  "nav-border",
  "nav-control",
  "nav-focus",
  "nav-danger",
  "nav-success",
  "nav-warning",
  ...NAV_AVATAR_TONES,
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];

// Text and the syntax colors of code (WCAG 1.4.3).
const TEXT = 4.5;
// The boundary of a field, the focus ring and a status shown only as an icon (WCAG 1.4.11).
const BOUNDARY = 3;

export interface ContrastRule {
  text: ThemeToken;
  on: readonly ThemeToken[];
  minimum: number;
}

const SURFACES = ["background", "surface", "surface-raised", "sunken"] as const;
// The shell's glow (`tint-amber`) lies behind the navigation: its text reads there, its status icons as on `nav-sunken`.
const NAV_SURFACES = ["nav", "nav-sunken", "nav-surface", "nav-raised", "tint-amber"] as const;
const STATUS = ["danger", "success", "warning"] as const;
const CODE = [
  "code-token-keyword",
  "code-token-string",
  "code-token-string-expression",
  "code-token-constant",
  "code-token-function",
  "code-token-inserted",
  "code-token-deleted",
  "code-token-changed",
] as const;

// The contrast table of DESIGN.md; contrast.test.mjs checks Nacho's own theme against it, theme.test.mjs derived ones.
export const CONTRAST_RULES: readonly ContrastRule[] = [
  { text: "foreground", on: SURFACES, minimum: TEXT },
  { text: "muted", on: SURFACES, minimum: TEXT },
  { text: "control", on: ["background", "surface", "surface-raised"], minimum: BOUNDARY },
  { text: "focus", on: SURFACES, minimum: BOUNDARY },
  // A link in code has the color of the focus ring.
  { text: "focus", on: ["surface-raised"], minimum: TEXT },
  ...STATUS.flatMap((status): ContrastRule[] => [
    { text: status, on: ["background", "surface", "surface-raised"], minimum: TEXT },
    { text: status, on: ["sunken"], minimum: BOUNDARY },
  ]),
  ...CODE.map((token): ContrastRule => ({ text: token, on: ["surface-raised"], minimum: TEXT })),
  { text: "accent-foreground", on: ["accent", "accent-hover"], minimum: TEXT },
  { text: "danger-foreground", on: ["danger", "danger-hover"], minimum: TEXT },
  { text: "nav-foreground", on: NAV_SURFACES, minimum: TEXT },
  { text: "nav-muted", on: NAV_SURFACES, minimum: TEXT },
  ...(
    [
      "nav-selected-foreground",
      "nav-selected-muted",
      "nav-selected-danger",
      "nav-selected-success",
      "nav-selected-warning",
    ] as const
  ).map((token): ContrastRule => ({ text: token, on: ["nav-selected"], minimum: TEXT })),
  { text: "nav-control", on: ["nav", "nav-surface", "nav-raised", "tint-amber"], minimum: BOUNDARY },
  { text: "nav-focus", on: NAV_SURFACES, minimum: BOUNDARY },
  ...(["nav-danger", "nav-success", "nav-warning"] as const).flatMap((status): ContrastRule[] => [
    { text: status, on: ["nav", "nav-surface", "nav-raised"], minimum: TEXT },
    { text: status, on: ["nav-sunken", "tint-amber"], minimum: BOUNDARY },
  ]),
];

// `surface-glass` is the surface at this share over whatever lies below (globals.css, `--opacity-glass`).
export const GLASS_SHARE = 0.6;
// The far end of an avatar's gradient mixes this share of its tone with the surface (globals.css, `--opacity-tone`).
export const TONE_SHARE = 0.55;

export interface GlassRule {
  text: ThemeToken;
  glass: ThemeToken;
  over: readonly ThemeToken[];
  minimum: number;
}

// Text on `surface-glass` (the switcher field, the hover of an entry) over both ends of the shell.
export const GLASS_RULES: readonly GlassRule[] = [
  { text: "nav-foreground", glass: "nav-surface", over: ["tint-amber", "nav"], minimum: TEXT },
  { text: "nav-muted", glass: "nav-surface", over: ["tint-amber", "nav"], minimum: TEXT },
];

export interface ToneRule {
  tone: ThemeToken;
  // Nacho's own tone it starts from, in the scheme of the content or of the navigation.
  start: AvatarToneToken;
  navigation: boolean;
  text: ThemeToken;
  surface: ThemeToken;
}

// The initials read on both ends of an avatar's gradient; here the tone moves until they do, not the text.
export const TONE_RULES: readonly ToneRule[] = AVATAR_TONES.flatMap((start): ToneRule[] => [
  { tone: start, start, navigation: false, text: "foreground", surface: "surface" },
  { tone: `nav-${start}`, start, navigation: true, text: "nav-foreground", surface: "nav-surface" },
]);

// What the screen shows of `surface-glass` over a surface.
export function glassOver(glass: Rgb, under: Rgb): Rgb {
  return over(glass, GLASS_SHARE, under);
}

// The far end of an avatar's gradient.
export function toneEnd(tone: Rgb, surface: Rgb): Rgb {
  return oklchToRgb(mixOklch(rgbToOklch(tone), rgbToOklch(surface), TONE_SHARE));
}

// The line between surfaces stays quieter than the boundary of an input field.
export const QUIETER_LINES = [
  { line: "border", field: "control", on: "surface" },
  { line: "nav-border", field: "nav-control", on: "nav-surface" },
] as const satisfies readonly { line: ThemeToken; field: ThemeToken; on: ThemeToken }[];

// The selected entry stands out from the navigation by at least this much; a Selected closer to Navigation moves away.
export const SELECTED_DISTINCT = 1.3;

type BaseToken = "foreground" | "muted" | "control" | "focus" | (typeof STATUS)[number] | (typeof CODE)[number];

interface BaseSet {
  colors: Readonly<Record<BaseToken, Oklch>>;
  avatars: Readonly<Record<AvatarToneToken, Oklch>>;
  overlay: { color: Oklch; alpha: number };
  // In Nacho's own theme also the navigation's, and so the color of the browser's frame.
  background: Oklch;
}

// Nacho's own values from globals.css, where a derived theme starts; theme.test.mjs compares the two.
export const NACHO: Readonly<Record<LightOrDark, BaseSet>> = {
  light: {
    colors: {
      foreground: [0.24, 0.02, 60],
      muted: [0.48, 0.02, 65],
      control: [0.62, 0.015, 85],
      focus: [0.5, 0.17, 255],
      danger: [0.52, 0.19, 27],
      success: [0.5, 0.13, 150],
      warning: [0.55, 0.13, 70],
      "code-token-keyword": [0.48, 0.19, 320],
      "code-token-string": [0.46, 0.12, 150],
      "code-token-string-expression": [0.46, 0.12, 150],
      "code-token-constant": [0.48, 0.16, 255],
      "code-token-function": [0.5, 0.15, 40],
      "code-token-inserted": [0.46, 0.12, 150],
      "code-token-deleted": [0.5, 0.19, 27],
      "code-token-changed": [0.48, 0.16, 255],
    },
    avatars: {
      "avatar-1": [0.9, 0.06, 80],
      "avatar-2": [0.89, 0.05, 40],
      "avatar-3": [0.9, 0.05, 145],
      "avatar-4": [0.9, 0.04, 200],
      "avatar-5": [0.9, 0.04, 255],
      "avatar-6": [0.9, 0.04, 320],
    },
    overlay: { color: [0.24, 0.02, 60], alpha: 0.45 },
    background: [0.985, 0.006, 85],
  },
  dark: {
    colors: {
      foreground: [0.95, 0.008, 85],
      muted: [0.72, 0.012, 80],
      control: [0.56, 0.012, 75],
      focus: [0.75, 0.13, 250],
      danger: [0.72, 0.16, 25],
      success: [0.75, 0.15, 150],
      warning: [0.8, 0.13, 80],
      "code-token-keyword": [0.8, 0.12, 320],
      "code-token-string": [0.8, 0.13, 150],
      "code-token-string-expression": [0.8, 0.13, 150],
      "code-token-constant": [0.8, 0.1, 245],
      "code-token-function": [0.82, 0.11, 65],
      "code-token-inserted": [0.8, 0.13, 150],
      "code-token-deleted": [0.78, 0.14, 25],
      "code-token-changed": [0.8, 0.1, 245],
    },
    avatars: {
      "avatar-1": [0.42, 0.07, 75],
      "avatar-2": [0.42, 0.07, 40],
      "avatar-3": [0.42, 0.06, 150],
      "avatar-4": [0.42, 0.05, 200],
      "avatar-5": [0.42, 0.06, 260],
      "avatar-6": [0.42, 0.06, 320],
    },
    overlay: { color: [0.1, 0.005, 75], alpha: 0.7 },
    background: [0.185, 0.008, 75],
  },
};

type Steps<Token extends ThemeToken> = Readonly<Record<LightOrDark, Readonly<Record<Token, number>>>>;

// Steps in OKLCH lightness from Background and from Navigation to the other surfaces, as between Nacho's own tokens.
export const SURFACE_STEPS: Steps<"background" | "surface-raised" | "sunken" | "border"> = {
  light: { background: -0.015, "surface-raised": -0.035, sunken: -0.05, border: -0.11 },
  dark: { background: -0.04, "surface-raised": 0.045, sunken: -0.07, border: 0.115 },
};

// `tint-amber`, the glow of the shell, belongs to the navigation: it follows from Navigation like its surfaces.
export const NAV_STEPS: Steps<"nav-sunken" | "nav-surface" | "nav-raised" | "nav-border" | "tint-amber"> = {
  light: {
    "nav-sunken": -0.035,
    "nav-surface": 0.015,
    "nav-raised": -0.02,
    "nav-border": -0.095,
    "tint-amber": -0.045,
  },
  dark: { "nav-sunken": -0.03, "nav-surface": 0.04, "nav-raised": 0.085, "nav-border": 0.155, "tint-amber": 0.085 },
};

// How far the hover of a filled button moves from its fill.
const HOVER_STEP = 0.05;
// The resolution with which a color's lightness moves until it reaches its contrast.
const LIGHTNESS_STEP = 0.005;
// Near black and near white for the text on a fill, in the hue of the fill.
const ON_DARK: Oklch = [0.22, 0.03, 0];
const ON_LIGHT: Oklch = [0.985, 0.006, 0];

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [1, 1, 1];

export interface DerivedTheme {
  // Whether the content is light or dark: follows from Background. Sets `color-scheme` and `data-theme`.
  scheme: LightOrDark;
  // The same for the navigation, from Navigation.
  navScheme: LightOrDark;
  // `#rrggbb` (`overlay` `#rrggbbaa`): exactly what the screen shows, on which the contrasts are computed.
  tokens: Readonly<Record<ThemeToken, string>>;
}

// Light when dark text reads better on the color than light text.
export function schemeOf(color: Rgb): LightOrDark {
  return contrast(color, BLACK) >= contrast(color, WHITE) ? "light" : "dark";
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

// The color as `#rrggbb` shows it: inside sRGB, each channel in 256 steps.
function drawn(color: Oklch): Rgb {
  return eachChannel(oklchToRgb(fitToGamut(color)), (value) => Math.round(clamp(value) * 255) / 255);
}

// Moves the lightness from `start` in one direction until `done` holds; null if it reaches black or white first.
function moved(start: Oklch, direction: 1 | -1, done: (color: Rgb) => boolean): Rgb | null {
  let lightness = clamp(start[0]);
  for (;;) {
    const color = drawn([lightness, start[1], start[2]]);
    if (done(color)) {
      return color;
    }
    if (lightness === (direction > 0 ? 1 : 0)) {
      return null;
    }
    lightness = clamp(lightness + direction * LIGHTNESS_STEP);
  }
}

// Darker on light surfaces, lighter on dark ones, until every contrast holds: black or white always gets there.
function readable(start: Oklch, targets: readonly (readonly [Rgb, number])[], scheme: LightOrDark): Rgb {
  const direction = scheme === "light" ? -1 : 1;
  const done = (color: Rgb) => targets.every(([surface, minimum]) => contrast(color, surface) >= minimum);
  return moved(start, direction, done) ?? drawn([direction > 0 ? 1 : 0, 0, 0]);
}

// A step that would leave the range or the scheme goes the other way, so that text reading on `base` reads here too.
function stepped(base: Rgb, step: number, scheme: LightOrDark): Rgb {
  const [lightness, chroma, hue] = rgbToOklch(base);
  for (const change of [step, -step]) {
    const target = lightness + change;
    if (target >= 0 && target <= 1) {
      const color = drawn([target, chroma, hue]);
      if (schemeOf(color) === scheme) {
        return color;
      }
    }
  }
  return base;
}

// Near black or near white on a fill, whichever reads better: one of black and white always reaches 4.58:1.
function onFill(fill: Rgb): Rgb {
  const hue = rgbToOklch(fill)[2];
  const dark = readable([ON_DARK[0], ON_DARK[1], hue], [[fill, TEXT]], "light");
  const light = readable([ON_LIGHT[0], ON_LIGHT[1], hue], [[fill, TEXT]], "dark");
  return contrast(dark, fill) >= contrast(light, fill) ? dark : light;
}

// Darker in a light theme, lighter in a dark one, or the other way if the text on it would no longer read.
function hovered(fill: Rgb, text: Rgb, scheme: LightOrDark): Rgb {
  const [lightness, chroma, hue] = rgbToOklch(fill);
  const first = scheme === "light" ? -HOVER_STEP : HOVER_STEP;
  for (const change of [first, -first]) {
    const target = lightness + change;
    if (target >= 0 && target <= 1) {
      const color = drawn([target, chroma, hue]);
      if (contrast(color, text) >= TEXT) {
        return color;
      }
    }
  }
  return fill;
}

// Lighter under dark text, darker under light text: at white or black the text reads, as it does on the surface.
function toned(start: Oklch, text: Rgb, surface: Rgb, scheme: LightOrDark): Rgb {
  const direction = scheme === "light" ? 1 : -1;
  const done = (tone: Rgb) => contrast(text, tone) >= TEXT && contrast(text, toneEnd(tone, surface)) >= TEXT;
  return moved(start, direction, done) ?? drawn([direction > 0 ? 1 : 0, 0, 0]);
}

// Selected too close to Navigation moves away from it, first in the direction it already lies in.
function distinct(selected: Rgb, navigation: Rgb): Rgb {
  const done = (color: Rgb) => contrast(color, navigation) >= SELECTED_DISTINCT;
  if (done(selected)) {
    return selected;
  }
  const start = rgbToOklch(selected);
  const away = luminance(selected) >= luminance(navigation) ? 1 : -1;
  return moved(start, away, done) ?? moved(start, away > 0 ? -1 : 1, done) ?? selected;
}

function color(colors: ThemeColors, key: keyof ThemeColors): Rgb {
  const value = parseHex(colors[key]);
  if (value === null) {
    throw new Error(`The color ${key} is not #rrggbb`);
  }
  return value;
}

export function deriveTheme(colors: ThemeColors): DerivedTheme {
  const background = color(colors, "background");
  const navigation = color(colors, "navigation");
  const accent = color(colors, "accent");
  const scheme = schemeOf(background);
  const navScheme = schemeOf(navigation);
  const values: Partial<Record<ThemeToken, Rgb>> = { surface: background, nav: navigation, accent };
  const derived = (token: ThemeToken) => {
    const value = values[token];
    if (value === undefined) {
      throw new Error(`${token} is not derived yet`);
    }
    return value;
  };
  const targets = (token: ThemeToken) => [
    ...CONTRAST_RULES.filter((rule) => rule.text === token).flatMap((rule) =>
      rule.on.map((surface) => [derived(surface), rule.minimum] as const),
    ),
    ...GLASS_RULES.filter((rule) => rule.text === token).flatMap((rule) =>
      rule.over.map((under) => [glassOver(derived(rule.glass), derived(under)), rule.minimum] as const),
    ),
  ];

  for (const [token, step] of Object.entries(SURFACE_STEPS[scheme])) {
    values[token as ThemeToken] = stepped(background, step, scheme);
  }
  for (const [token, step] of Object.entries(NAV_STEPS[navScheme])) {
    values[token as ThemeToken] = stepped(navigation, step, navScheme);
  }
  const selected = distinct(color(colors, "selected"), navigation);
  values["nav-selected"] = selected;

  const base = NACHO[scheme].colors;
  for (const token of Object.keys(base) as BaseToken[]) {
    values[token] = readable(base[token], targets(token), scheme);
  }
  const navBase = NACHO[navScheme].colors;
  for (const token of ["foreground", "muted", "control", "focus", ...STATUS] as const) {
    const navToken = `nav-${token}` as const;
    values[navToken] = readable(navBase[token], targets(navToken), navScheme);
  }
  // The current entry draws text, counters and status icons on Selected, which may be lighter or darker than Navigation.
  const selectedScheme = schemeOf(selected);
  const selectedBase = NACHO[selectedScheme].colors;
  for (const token of ["foreground", "muted", ...STATUS] as const) {
    const selectedToken = `nav-selected-${token}` as const;
    values[selectedToken] = readable(selectedBase[token], targets(selectedToken), selectedScheme);
  }

  for (const rule of TONE_RULES) {
    const toneScheme = rule.navigation ? navScheme : scheme;
    values[rule.tone] = toned(
      NACHO[toneScheme].avatars[rule.start],
      derived(rule.text),
      derived(rule.surface),
      toneScheme,
    );
  }

  const accentForeground = onFill(accent);
  values["accent-foreground"] = accentForeground;
  values["accent-hover"] = hovered(accent, accentForeground, scheme);
  const danger = derived("danger");
  const dangerForeground = onFill(danger);
  values["danger-foreground"] = dangerForeground;
  values["danger-hover"] = hovered(danger, dangerForeground, scheme);

  const overlay = NACHO[scheme].overlay;
  const alpha = Math.round(overlay.alpha * 255)
    .toString(16)
    .padStart(2, "0");
  const tokens = Object.fromEntries(
    THEME_TOKENS.map((token) => [
      token,
      token === "overlay" ? `${formatHex(drawn(overlay.color))}${alpha}` : formatHex(derived(token)),
    ]),
  ) as Record<ThemeToken, string>;
  return { scheme, navScheme, tokens };
}

// The four colors as the screen shows them: a Selected too close to Navigation as it is moved away (`distinct`).
export function asShown(colors: ThemeColors): ThemeColors {
  return { ...colors, selected: deriveTheme(colors).tokens["nav-selected"] };
}

// Whether two sets are the same colors, whatever the case of their letters.
export function sameColors(first: ThemeColors, second: ThemeColors): boolean {
  return THEME_COLOR_KEYS.every((key) => first[key].toLowerCase() === second[key].toLowerCase());
}

// The share code: the four colors in the order of THEME_COLOR_KEYS, lower case, separated by commas.
export function formatShareCode(colors: ThemeColors): string {
  return THEME_COLOR_KEYS.map((key) => colors[key].toLowerCase()).join(",");
}

// Reads a share code in upper or lower case, with spaces around the commas; null unless it is exactly four colors.
export function parseShareCode(text: string): ThemeColors | null {
  const parts = text.trim().split(/\s*,\s*/);
  const [navigation, selected, accent, background] = parts;
  if (
    parts.length !== THEME_COLOR_KEYS.length ||
    navigation === undefined ||
    selected === undefined ||
    accent === undefined ||
    background === undefined ||
    !parts.every(isHexColor)
  ) {
    return null;
  }
  return {
    navigation: navigation.toLowerCase(),
    selected: selected.toLowerCase(),
    accent: accent.toLowerCase(),
    background: background.toLowerCase(),
  };
}
