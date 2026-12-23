import type { LanguageRegistration } from "shiki/core";
import { type CodeLanguage, isCodeLanguage } from "./code-language.ts";
import type { CodeLine, CodeToken } from "./highlight.ts";

// What the page and the worker exchange when highlighting code (src/lib/highlight-runner.ts,
// src/lib/highlight-worker.ts).

// The page hands over the rules of a language before the first block that needs them, once for text in Latin-1 and once
// for wider text (`wide`), or asks for a block in one of these languages.
export type HighlightRequest =
  | { type: "language"; language: CodeLanguage; wide: boolean; rules: LanguageRegistration[] }
  | { type: "code"; id: number; code: string; language: CodeLanguage };

// The worker is ready for the next request: after its start and after each language. Or it has highlighted a block;
// null: the block stays plain.
export type HighlightReply = { type: "ready" } | { type: "highlighted"; id: number; lines: CodeLine[] | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRules(value: unknown): value is LanguageRegistration {
  return isRecord(value) && typeof value.name === "string" && typeof value.scopeName === "string";
}

function isToken(value: unknown): value is CodeToken {
  return (
    isRecord(value) &&
    typeof value.start === "number" &&
    typeof value.text === "string" &&
    (value.color === null || typeof value.color === "string")
  );
}

function isLine(value: unknown): value is CodeLine {
  return (
    isRecord(value) && typeof value.start === "number" && Array.isArray(value.tokens) && value.tokens.every(isToken)
  );
}

export function parseHighlightRequest(data: unknown): HighlightRequest | null {
  if (!isRecord(data) || typeof data.language !== "string" || !isCodeLanguage(data.language)) {
    return null;
  }
  const { language } = data;
  if (
    data.type === "language" &&
    typeof data.wide === "boolean" &&
    Array.isArray(data.rules) &&
    data.rules.every(isRules)
  ) {
    return { type: "language", language, wide: data.wide, rules: data.rules };
  }
  if (data.type === "code" && typeof data.id === "number" && typeof data.code === "string") {
    return { type: "code", id: data.id, code: data.code, language };
  }
  return null;
}

export function parseHighlightReply(data: unknown): HighlightReply | null {
  if (!isRecord(data)) {
    return null;
  }
  if (data.type === "ready") {
    return { type: "ready" };
  }
  if (data.type !== "highlighted" || typeof data.id !== "number") {
    return null;
  }
  if (data.lines === null) {
    return { type: "highlighted", id: data.id, lines: null };
  }
  if (!Array.isArray(data.lines) || !data.lines.every(isLine)) {
    return null;
  }
  return { type: "highlighted", id: data.id, lines: data.lines };
}
