import type { CodeRange, Reading } from "./markdown-syntax.ts";

// What the page and the worker exchange when reading long texts (src/lib/markdown-reader.ts,
// src/lib/markdown-worker.ts).

// The page asks for a text to be read.
export interface ReadRequest {
  id: number;
  text: string;
  // Whether the Space has formulas.
  formulas: boolean;
}

// The worker is ready, or it has read a text and says how long that took.
export type ReadReply = { type: "ready" } | { type: "read"; id: number; reading: Reading; ms: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCodeRange(value: unknown): value is CodeRange {
  return Array.isArray(value) && value.length === 2 && value.every((entry) => typeof entry === "number");
}

export function parseReadRequest(data: unknown): ReadRequest | null {
  if (
    !isRecord(data) ||
    typeof data.id !== "number" ||
    typeof data.text !== "string" ||
    typeof data.formulas !== "boolean"
  ) {
    return null;
  }
  return { id: data.id, text: data.text, formulas: data.formulas };
}

export function parseReadReply(data: unknown): ReadReply | null {
  if (!isRecord(data)) {
    return null;
  }
  if (data.type === "ready") {
    return { type: "ready" };
  }
  const reading = data.reading;
  if (
    data.type !== "read" ||
    typeof data.id !== "number" ||
    typeof data.ms !== "number" ||
    !isRecord(reading) ||
    typeof reading.markdown !== "boolean" ||
    !Array.isArray(reading.code) ||
    !reading.code.every(isCodeRange)
  ) {
    return null;
  }
  return { type: "read", id: data.id, reading: { markdown: reading.markdown, code: reading.code }, ms: data.ms };
}
