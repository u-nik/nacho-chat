import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { THEME_PRESETS } from "../../src/constants/themes.ts";
import {
  appliedTheme,
  applyTheme,
  decodeThemeCache,
  encodeThemeCache,
  NACHO_THEME_COLOR,
  storedColorScheme,
} from "../../src/lib/appearance.ts";
import { deriveTheme, THEME_TOKENS } from "../../src/lib/theme.ts";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const plum = THEME_PRESETS.find((preset) => preset.id === "plum").colors;

// Just as much of a document as applyTheme and the script in index.html use: <html> with its attributes and inline
// style, and the two `theme-color` elements as index.html has them.
function fakeDocument() {
  const attributes = new Map();
  const properties = new Map();
  const metas = [...html.matchAll(/<meta name="theme-color" media="([^"]+)" content="([^"]+)" \/>/g)].map(
    ([, media, content]) => {
      const values = new Map([
        ["media", media],
        ["content", content],
      ]);
      return {
        getAttribute: (name) => values.get(name) ?? null,
        setAttribute: (name, value) => void values.set(name, String(value)),
      };
    },
  );
  assert.equal(metas.length, 2, "index.html has two theme-color elements");
  return {
    documentElement: {
      setAttribute: (name, value) => void attributes.set(name, String(value)),
      removeAttribute: (name) => void attributes.delete(name),
      style: {
        setProperty: (name, value) => void properties.set(name, String(value)),
        removeProperty: (name) => {
          const before = properties.get(name) ?? "";
          properties.delete(name);
          return before;
        },
      },
    },
    querySelectorAll: (selector) => {
      assert.equal(selector, 'meta[name="theme-color"]');
      return metas;
    },
    // What a test compares.
    state: () => ({
      attributes: Object.fromEntries(attributes),
      properties: Object.fromEntries(properties),
      themeColors: metas.map((meta) => meta.getAttribute("content")),
    }),
  };
}

// Runs the script for the colors in index.html's <head> as the browser would before the first paint.
function runHeadScript(document, entries) {
  const script = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].find(([, code]) => code.includes("-theme`"));
  assert.ok(script, "index.html has an inline script for the colors in <head>");
  const storage = new Map(Object.entries(entries));
  const localStorage = { getItem: (key) => storage.get(key) ?? null };
  vm.runInNewContext(script[1], { document, localStorage, JSON });
}

test("colors of one's own decide everything, also over a fixed scheme", () => {
  const theme = deriveTheme(plum);
  for (const scheme of [undefined, "system", "light", "dark"]) {
    assert.deepEqual(appliedTheme(scheme, plum), {
      theme: theme.scheme,
      navTheme: theme.navScheme,
      tokens: theme.tokens,
      themeColor: plum.navigation,
    });
  }
});

test("without colors of one's own, the account's scheme applies with Nacho's own colors", () => {
  assert.deepEqual(appliedTheme("dark", null), {
    theme: "dark",
    navTheme: null,
    tokens: null,
    themeColor: NACHO_THEME_COLOR.dark,
  });
  assert.deepEqual(appliedTheme("light", undefined).themeColor, NACHO_THEME_COLOR.light);
  // The system's setting, and an answer of a pod that does not know the scheme yet: nothing is fixed.
  for (const scheme of ["system", undefined]) {
    assert.deepEqual(appliedTheme(scheme, null), { theme: null, navTheme: null, tokens: null, themeColor: null });
  }
});

test("Nacho's theme colors are those of index.html", () => {
  const document = fakeDocument();
  assert.deepEqual(document.state().themeColors, [NACHO_THEME_COLOR.light, NACHO_THEME_COLOR.dark]);
});

test("applying sets the tokens, the schemes and theme-color, and going back takes them away again", () => {
  const document = fakeDocument();
  const before = document.state();
  const applied = appliedTheme("system", plum);
  applyTheme(document, applied);
  const { attributes, properties, themeColors } = document.state();
  assert.deepEqual(attributes, { "data-theme": applied.theme, "data-nav-theme": applied.navTheme });
  assert.equal(Object.keys(properties).length, THEME_TOKENS.length);
  assert.equal(properties["--nav"], plum.navigation);
  assert.equal(properties["--surface"], plum.background);
  assert.deepEqual(themeColors, [plum.navigation, plum.navigation]);

  applyTheme(document, appliedTheme("dark", null));
  assert.deepEqual(document.state(), {
    attributes: { "data-theme": "dark" },
    properties: {},
    themeColors: [NACHO_THEME_COLOR.dark, NACHO_THEME_COLOR.dark],
  });
  applyTheme(document, appliedTheme("system", null));
  assert.deepEqual(document.state(), before);
});

test("what the device keeps reads back as it was written", () => {
  for (const cache of [
    { colorScheme: "system", applied: appliedTheme("system", plum) },
    { colorScheme: "dark", applied: appliedTheme("dark", null) },
    { colorScheme: "system", applied: appliedTheme("system", null) },
  ]) {
    assert.deepEqual(decodeThemeCache(encodeThemeCache(cache)), cache);
  }
});

test("a broken value on the device counts as nothing", () => {
  const good = JSON.parse(encodeThemeCache({ colorScheme: "light", applied: appliedTheme("light", plum) }));
  const broken = [
    null,
    "",
    "{",
    "null",
    "[]",
    JSON.stringify({ ...good, colorScheme: "custom" }),
    JSON.stringify({ ...good, theme: "blue" }),
    JSON.stringify({ ...good, navTheme: undefined }),
    JSON.stringify({ ...good, themeColor: "red" }),
    JSON.stringify({ ...good, tokens: "none" }),
    JSON.stringify({ ...good, tokens: { ...good.tokens, nav: "url(x)" } }),
    JSON.stringify({ ...good, tokens: { ...good.tokens, nav: undefined } }),
  ];
  for (const stored of broken) {
    assert.equal(decodeThemeCache(stored), null, String(stored));
  }
});

test("another tab's scheme reads also from a record of another release, with other tokens", () => {
  const good = JSON.parse(encodeThemeCache({ colorScheme: "dark", applied: appliedTheme("dark", plum) }));
  const { "avatar-1": _tone, ...older } = good.tokens;
  const stored = JSON.stringify({ ...good, tokens: older });
  assert.equal(decodeThemeCache(stored), null);
  assert.equal(storedColorScheme(stored), "dark");
  for (const broken of [null, "", "{", "null", JSON.stringify({ ...good, colorScheme: "custom" })]) {
    assert.equal(storedColorScheme(broken), null, String(broken));
  }
});

test("the script in index.html applies what the device keeps exactly as the app does", () => {
  for (const applied of [appliedTheme("system", plum), appliedTheme("dark", null), appliedTheme("light", null)]) {
    const byScript = fakeDocument();
    runHeadScript(byScript, {
      "nacho-account": "a1",
      "nacho-a1-theme": encodeThemeCache({ colorScheme: "system", applied }),
    });
    const byApp = fakeDocument();
    applyTheme(byApp, applied);
    assert.deepEqual(byScript.state(), byApp.state());
  }
});

test("the script in index.html leaves Nacho's own colors without an account, without a value or with a broken one", () => {
  const untouched = fakeDocument().state();
  for (const entries of [
    {},
    { "nacho-account": "a1" },
    { "nacho-account": "a1", "nacho-a1-theme": "{" },
    { "nacho-account": "a1", "nacho-a1-theme": "42" },
    {
      "nacho-account": "a2",
      "nacho-a1-theme": encodeThemeCache({ colorScheme: "dark", applied: appliedTheme("dark", null) }),
    },
  ]) {
    const document = fakeDocument();
    runHeadScript(document, entries);
    assert.deepEqual(document.state(), untouched, JSON.stringify(entries));
  }
});
