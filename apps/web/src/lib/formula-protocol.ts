import { type FormulaElement, isFormulaElement } from "./formula-tree.ts";

// What the page and the worker exchange about formulas (src/lib/formula-runner.ts, src/lib/formula-worker.ts).

// The page asks for a formula; `display`: it stands on its own line.
export interface FormulaRequest {
  id: number;
  source: string;
  display: boolean;
}

// The worker is ready, or it has read a formula; null: it cannot be read.
export type FormulaReply = { type: "ready" } | { type: "formula"; id: number; formula: FormulaElement | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseFormulaRequest(data: unknown): FormulaRequest | null {
  if (
    !isRecord(data) ||
    typeof data.id !== "number" ||
    typeof data.source !== "string" ||
    typeof data.display !== "boolean"
  ) {
    return null;
  }
  return { id: data.id, source: data.source, display: data.display };
}

export function parseFormulaReply(data: unknown): FormulaReply | null {
  if (!isRecord(data)) {
    return null;
  }
  if (data.type === "ready") {
    return { type: "ready" };
  }
  if (data.type !== "formula" || typeof data.id !== "number") {
    return null;
  }
  const { id, formula } = data;
  return formula === null || isFormulaElement(formula) ? { type: "formula", id, formula } : null;
}
