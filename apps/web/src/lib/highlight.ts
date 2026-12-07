import type { HighlighterCore, LanguageRegistration } from "shiki/core";
import type { CodeLanguage } from "./code-language.ts";

// Die Syntaxhervorhebung (shiki). Nichts davon gehört zum ersten Laden: Der Kern und jede Sprache sind eigene Dateien des Builds und kommen erst, wenn ein Codeblock sie braucht.
const LOADERS: Record<CodeLanguage, () => Promise<{ default: LanguageRegistration[] }>> = {
  bash: () => import("shiki/langs/bash.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  dart: () => import("shiki/langs/dart.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  elixir: () => import("shiki/langs/elixir.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  hcl: () => import("shiki/langs/hcl.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  makefile: () => import("shiki/langs/makefile.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  nginx: () => import("shiki/langs/nginx.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  protobuf: () => import("shiki/langs/protobuf.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  r: () => import("shiki/langs/r.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scala: () => import("shiki/langs/scala.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  zig: () => import("shiki/langs/zig.mjs"),
};

const THEME = "nacho";

// Ein Stück einer Zeile in einer Farbe. `start` ist seine Stelle im Text: Daran erkennt die Darstellung es wieder.
export interface CodeToken {
  start: number;
  text: string;
  // Ein Verweis auf eine Farbe des Themes (`var(--code-token-…)`, globals.css); null: die Schriftfarbe des Blocks.
  color: string | null;
}

export interface CodeLine {
  start: number;
  tokens: CodeToken[];
}

let core: Promise<HighlighterCore> | null = null;

// Die Regeln der Sprachen laufen als reguläre Ausdrücke des Browsers, ohne WebAssembly: Das ließe die Content Security Policy nicht zu. Die Farben stehen nicht im Ergebnis, sondern als Variablen im Theme, hell und dunkel.
function highlighter(): Promise<HighlighterCore> {
  core ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([shiki, engine]) =>
    shiki.createHighlighterCore({
      themes: [shiki.createCssVariablesTheme({ name: THEME, variablePrefix: "--code-", fontStyle: false })],
      langs: [],
      engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
    }),
  );
  // Ein gescheitertes Laden (Netz) soll der nächste Block neu versuchen.
  core.catch(() => {
    core = null;
  });
  return core;
}

// Zerlegt Code in Zeilen und farbige Stücke.
export async function highlightCode(code: string, language: CodeLanguage): Promise<CodeLine[]> {
  const shiki = await highlighter();
  if (!shiki.getLoadedLanguages().includes(language)) {
    const registration = await LOADERS[language]();
    await shiki.loadLanguage(registration.default);
  }
  const { tokens } = shiki.codeToTokens(code, { lang: language, theme: THEME });
  let start = 0;
  return tokens.map((line) => {
    const lineStart = line[0]?.offset ?? start;
    const last = line.at(-1);
    // Die nächste Zeile beginnt hinter dem Zeilenende; eine leere hat keine Stücke, an denen es abzulesen wäre.
    start = (last === undefined ? lineStart : last.offset + last.content.length) + 1;
    return {
      start: lineStart,
      tokens: line.map((token) => ({ start: token.offset, text: token.content, color: token.color ?? null })),
    };
  });
}
