import type { HighlighterCore, LanguageRegistration } from "shiki/core";
import type { CodeLanguage } from "./code-language.ts";

// Syntax highlighting (shiki). None of it is part of the first load: the core and each language are separate files of
// the build and come only when a code block needs them.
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

// A piece of a line in one color. `start` is its position in the text: the rendering recognizes it by that.
export interface CodeToken {
  start: number;
  text: string;
  // A reference to a color of the theme (`var(--code-token-…)`, globals.css); null: the block's text color.
  color: string | null;
}

export interface CodeLine {
  start: number;
  tokens: CodeToken[];
}

let core: Promise<HighlighterCore> | null = null;

// The languages' rules run as the browser's regular expressions, without WebAssembly: the Content Security Policy would
// not allow that. The colors are not in the result but are variables in the theme, light and dark.
function highlighter(): Promise<HighlighterCore> {
  core ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([shiki, engine]) =>
    shiki.createHighlighterCore({
      themes: [shiki.createCssVariablesTheme({ name: THEME, variablePrefix: "--code-", fontStyle: false })],
      langs: [],
      engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
    }),
  );
  // A failed load (network) should be retried by the next block.
  core.catch(() => {
    core = null;
  });
  return core;
}

// Splits code into lines and colored pieces.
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
    // The next line starts after the line end; an empty one has no pieces to read that from.
    start = (last === undefined ? lineStart : last.offset + last.content.length) + 1;
    return {
      start: lineStart,
      tokens: line.map((token) => ({ start: token.offset, text: token.content, color: token.color ?? null })),
    };
  });
}
