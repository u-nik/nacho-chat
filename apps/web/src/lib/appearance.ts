import type { ColorScheme, ThemeColors } from "../types/index.ts";
import { formatHex, isHexColor, oklchToRgb } from "./color.ts";
import { deriveTheme, type LightOrDark, NACHO, THEME_TOKENS, type ThemeToken } from "./theme.ts";

// What colors the page has (docs/specification.md 3.16, 5.12): in a Space with colors of one's own, the theme derived
// from them; otherwise Nacho's own in the account's scheme. The shell applies it to <html>, and the device keeps it for
// the script in index.html, which applies it again before the first paint.

export interface AppliedTheme {
  // `data-theme` on <html>, and with it `color-scheme`; null: the browser's setting.
  theme: LightOrDark | null;
  // `data-nav-theme`: the scheme of the navigation, for its scroll bars and native controls; null: that of the page.
  navTheme: LightOrDark | null;
  // The tokens set on <html>; null: Nacho's own from globals.css.
  tokens: Readonly<Record<ThemeToken, string>> | null;
  // The color of the browser's bar and the frame of the installed app; null: index.html's per scheme.
  themeColor: string | null;
}

const NACHO_OWN: AppliedTheme = { theme: null, navTheme: null, tokens: null, themeColor: null };

// The `theme-color` of index.html in each scheme: Nacho's background, which in its own theme is also the navigation's
// (scripts/app-manifest.mjs writes the same values there).
export const NACHO_THEME_COLOR: Readonly<Record<LightOrDark, string>> = {
  light: formatHex(oklchToRgb(NACHO.light.background)),
  dark: formatHex(oklchToRgb(NACHO.dark.background)),
};

export function appliedTheme(scheme: ColorScheme | undefined, colors: ThemeColors | null | undefined): AppliedTheme {
  if (colors != null) {
    const theme = deriveTheme(colors);
    return { theme: theme.scheme, navTheme: theme.navScheme, tokens: theme.tokens, themeColor: theme.tokens.nav };
  }
  if (scheme === "light" || scheme === "dark") {
    return { theme: scheme, navTheme: null, tokens: null, themeColor: NACHO_THEME_COLOR[scheme] };
  }
  return NACHO_OWN;
}

// What the device keeps under `theme` (storage.ts): the theme applied last, flat, as the script in index.html reads
// it, and the account's scheme, through which the other tabs notice a change of it.
export interface ThemeCache {
  colorScheme: ColorScheme;
  applied: AppliedTheme;
}

export function encodeThemeCache({ colorScheme, applied }: ThemeCache): string {
  return JSON.stringify({ colorScheme, ...applied });
}

const SCHEMES: readonly ColorScheme[] = ["system", "light", "dark"];
// A token's value as deriveTheme writes it: `#rrggbb`, `overlay` with an alpha.
const TOKEN_VALUE = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/;

function lightOrDark(value: unknown): LightOrDark | null | undefined {
  return value === "light" || value === "dark" || value === null ? value : undefined;
}

// Only the account's scheme from what another tab stored: a tab of another release writes other tokens, and its change
// of scheme must still reach this one.
export function storedColorScheme(stored: string | null): ColorScheme | null {
  if (stored === null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(stored);
    const scheme = typeof value === "object" && value !== null ? (value as Record<string, unknown>).colorScheme : null;
    return SCHEMES.find((entry) => entry === scheme) ?? null;
  } catch {
    return null;
  }
}

// Nobody has checked what is stored on the device: anything that is not what encodeThemeCache writes counts as
// nothing.
export function decodeThemeCache(stored: string | null): ThemeCache | null {
  if (stored === null) {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const colorScheme = SCHEMES.find((scheme) => scheme === record.colorScheme);
  const theme = lightOrDark(record.theme);
  const navTheme = lightOrDark(record.navTheme);
  const themeColor = record.themeColor;
  if (
    colorScheme === undefined ||
    theme === undefined ||
    navTheme === undefined ||
    (themeColor !== null && (typeof themeColor !== "string" || !isHexColor(themeColor)))
  ) {
    return null;
  }
  let tokens: Record<ThemeToken, string> | null = null;
  if (record.tokens !== null) {
    if (typeof record.tokens !== "object" || record.tokens === undefined) {
      return null;
    }
    const given = record.tokens as Record<string, unknown>;
    const entries = THEME_TOKENS.map((token) => [token, given[token]] as const);
    if (!entries.every(([, entry]) => typeof entry === "string" && TOKEN_VALUE.test(entry))) {
      return null;
    }
    tokens = Object.fromEntries(entries) as Record<ThemeToken, string>;
  }
  return { colorScheme, applied: { theme, navTheme, tokens, themeColor } };
}

// What applyTheme needs of the document: <html> and the `theme-color` elements. `document` is one.
export interface ThemeDocument {
  documentElement: {
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    style: { setProperty(name: string, value: string): void; removeProperty(name: string): string };
  };
  querySelectorAll(selectors: string): Iterable<{
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
  }>;
}

// Sets the tokens through the CSSOM, which the Content-Security-Policy allows (5.12); what does not apply is taken
// away, so that globals.css speaks again. index.html does the same before the first paint: both change together.
export function applyTheme(document: ThemeDocument, applied: AppliedTheme): void {
  const root = document.documentElement;
  const attributes = [
    ["data-theme", applied.theme],
    ["data-nav-theme", applied.navTheme],
  ] as const;
  for (const [name, value] of attributes) {
    if (value === null) {
      root.removeAttribute(name);
    } else {
      root.setAttribute(name, value);
    }
  }
  for (const token of THEME_TOKENS) {
    const value = applied.tokens?.[token];
    if (value === undefined) {
      root.style.removeProperty(`--${token}`);
    } else {
      root.style.setProperty(`--${token}`, value);
    }
  }
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const dark = meta.getAttribute("media")?.includes("dark") === true;
    meta.setAttribute("content", applied.themeColor ?? NACHO_THEME_COLOR[dark ? "dark" : "light"]);
  }
}
