import { useEffect, useState } from "react";
import type { FormulaElement } from "@/lib/formula-tree";
import { formulaWithFont } from "@/lib/queries/formulas";

// Reads a formula of a text that must not outlast the component that shows it (a self-deleting message, specification
// 3.7): a query would keep the source as its key. undefined: not read yet; null: it stays its source.
export function usePassingFormula(
  source: string,
  display: boolean,
  enabled: boolean,
): FormulaElement | null | undefined {
  const [read, setRead] = useState<{ source: string; display: boolean; formula: FormulaElement | null } | null>(null);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let isShown = true;
    const ask = () => {
      formulaWithFont(source, display).then(
        (formula) => {
          if (isShown) {
            setRead({ source, display, formula });
          }
        },
        // The tool has not loaded: again once there is a connection, as a query does it.
        () => {
          if (isShown) {
            window.addEventListener("online", ask, { once: true });
          }
        },
      );
    };
    ask();
    return () => {
      isShown = false;
      window.removeEventListener("online", ask);
    };
  }, [source, display, enabled]);
  return read !== null && read.source === source && read.display === display ? read.formula : undefined;
}
