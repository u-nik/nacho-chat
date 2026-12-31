import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { FormulaElement } from "@/lib/formula-tree";
import { forgetFormula, formulaWithFont } from "@/lib/queries/formulas";

// Reads a formula of a text that must not outlast the component that shows it (a self-deleting message, specification
// 3.7): a query would keep the source as its key. The one of the field its author wrote it in goes with it.
// undefined: not read yet; null: it stays its source.
export function usePassingFormula(
  source: string,
  display: boolean,
  enabled: boolean,
): FormulaElement | null | undefined {
  const [read, setRead] = useState<{ source: string; display: boolean; formula: FormulaElement | null } | null>(null);
  const client = useQueryClient();
  useEffect(() => () => forgetFormula(client, source, display), [client, source, display]);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let shown = true;
    const keep = (formula: FormulaElement | null) => {
      if (shown) {
        setRead({ source, display, formula });
      }
    };
    formulaWithFont(source, display).then(keep, () => keep(null));
    return () => {
      shown = false;
    };
  }, [source, display, enabled]);
  return read !== null && read.source === source && read.display === display ? read.formula : undefined;
}
