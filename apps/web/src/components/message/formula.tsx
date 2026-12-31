import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { formulaQueries } from "@/lib/queries/formulas";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { FormulaDrawing } from "./formula-drawing";
import { useOverflow } from "./use-overflow";
import { useSeen } from "./use-seen";

interface FormulaProps {
  // LaTeX, without the dollar signs around it.
  source: string;
  // It stands on its own line.
  display: boolean;
  // Whether it is drawn at all; otherwise its source appears (drawFormulas in src/lib/markdown.ts).
  drawn?: boolean;
  // In a field, the formula is a unit of the text: the field has the focus, also while it is selected.
  inField?: boolean;
}

// A formula: in a message, in the composer and in the dialog that changes one. The tool that reads it loads once the
// first formula is visible. Until then, and if it cannot be read, is too long or takes too long, its source appears as
// it stands in the text (src/lib/formula-runner.ts).
export function Formula({ source, display, drawn = true, inField = false }: FormulaProps) {
  const messages = useMessages();
  const ref = useRef<HTMLSpanElement>(null);
  const readable = drawn && source.trim() !== "";
  const seen = useSeen(ref, readable);
  const { data, isPending } = useQuery({ ...formulaQueries.formula(source, display), enabled: seen && readable });
  const overflows = useOverflow(ref);
  const formula = readable ? (data ?? null) : null;
  return (
    <span
      ref={ref}
      className={cn(
        "max-w-full",
        // What a formula draws stays within its own box: it can move its parts anywhere.
        display ? "block w-fit self-start" : "inline-block",
        overflows ? "overflow-x-auto overflow-y-hidden" : "overflow-clip",
      )}
      data-testid="formula"
      // For copying it into a field (src/lib/rich-text/formula-node.ts).
      data-latex={source}
      data-display={display ? "block" : "inline"}
      data-formula={formula !== null ? "drawn" : readable && isPending ? "pending" : "source"}
      {...(overflows && !inField ? { role: "group", tabIndex: 0, "aria-label": messages.message.formula } : {})}
    >
      {formula === null ? (
        <code
          className={cn(
            "rounded-control border border-border bg-surface-raised font-mono text-code",
            display ? "block whitespace-pre-wrap px-3 py-2" : "px-1",
          )}
        >
          {display ? `$$\n${source}\n$$` : `$$${source}$$`}
        </code>
      ) : (
        <FormulaDrawing formula={formula} />
      )}
    </span>
  );
}
