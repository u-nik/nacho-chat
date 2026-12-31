import { queryOptions } from "@tanstack/react-query";
import { FORMULA_FIELD_KEPT_MS, FORMULA_FONT_WAIT_MS } from "@/constants/chat";
import { readFormula } from "@/lib/formula-runner";
import type { FormulaElement } from "@/lib/formula-tree";

export const formulaKeys = {
  // All formulas: read in the browser, not fetched from the server.
  all: () => ["formula"] as const,
};

// Loads the font of formulas (src/globals.css) with the first one, so that a formula does not change its size once more
// when the font arrives. A formula also shows without it.
async function formulaFont(): Promise<void> {
  const patience = new Promise((resolve) => setTimeout(resolve, FORMULA_FONT_WAIT_MS));
  await Promise.race([document.fonts.load('1em "Nacho Math"').catch(() => []), patience]);
}

// Reads a formula, and has its font ready. null: it stays its source.
export async function formulaWithFont(source: string, display: boolean): Promise<FormulaElement | null> {
  const [formula] = await Promise.all([readFormula(source, display), formulaFont()]);
  return formula;
}

export const formulaQueries = {
  // The elements of a formula; null: it stays its source. In the cache for the same reason as the colors of code
  // (src/lib/queries/highlight.ts).
  formula: (source: string, display: boolean) =>
    queryOptions({
      queryKey: [...formulaKeys.all(), display, source] as const,
      queryFn: () => formulaWithFont(source, display),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
  // The same for a field and for the dialog, which asks for one with every letter.
  written: (source: string, display: boolean) =>
    queryOptions({ ...formulaQueries.formula(source, display), gcTime: FORMULA_FIELD_KEPT_MS }),
};
