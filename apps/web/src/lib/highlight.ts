import {
  createCssVariablesTheme,
  createHighlighterCoreSync,
  type HighlighterCore,
  type LanguageRegistration,
} from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { HIGHLIGHT_LENGTH_MAX, HIGHLIGHT_LINE_MAX } from "../constants/chat.ts";
import type { CodeLanguage } from "./code-language.ts";

// Syntax highlighting (shiki). It has no time limit of its own: the rules are regular expressions, and on some input
// one of them runs for minutes. Only the worker (src/lib/highlight-worker.ts) therefore loads this module, never the
// page, which asks src/lib/highlight-runner.ts.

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

let core: HighlighterCore | null = null;

// The languages' rules run as the browser's regular expressions, without WebAssembly: the Content Security Policy would
// not allow that. The colors are not in the result but are variables in the theme, light and dark.
function highlighter(): HighlighterCore {
  core ??= createHighlighterCoreSync({
    themes: [createCssVariablesTheme({ name: THEME, variablePrefix: "--code-", fontStyle: false })],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return core;
}

// Adds the rules of a language (loadLanguage in src/lib/highlight-languages.ts). A language that is already there keeps
// what has been compiled for it.
export function addLanguage(language: CodeLanguage, rules: LanguageRegistration[]): void {
  if (!highlighter().getLoadedLanguages().includes(language)) {
    highlighter().loadLanguageSync(rules);
  }
}

// The same text, stored in one byte per character if its characters allow it. A piece cut out of a message keeps the
// two bytes of the whole: with an emoji in the sentence before the code, Safari would compile every rule again for it.
export function narrowed(text: string): string {
  return JSON.parse(JSON.stringify(text)) as string;
}

// Splits code into lines and colored pieces. A line from HIGHLIGHT_LINE_MAX on is one piece without a color; null: the
// block is too long and stays plain as a whole.
export function highlightCode(code: string, language: CodeLanguage): CodeLine[] | null {
  if (code.length > HIGHLIGHT_LENGTH_MAX) {
    return null;
  }
  const { tokens } = highlighter().codeToTokens(code, {
    lang: language,
    theme: THEME,
    tokenizeMaxLineLength: HIGHLIGHT_LINE_MAX,
  });
  let start = 0;
  return tokens.map((line) => {
    const lineStart = line[0]?.offset ?? start;
    const last = line.at(-1);
    // The next line starts after the line end; an empty one has no pieces to read that from.
    start = (last === undefined ? lineStart : last.offset + last.content.length) + 1;
    return {
      start: lineStart,
      // A line that was too long has the empty color.
      tokens: line.map((token) => ({ start: token.offset, text: token.content, color: token.color || null })),
    };
  });
}
