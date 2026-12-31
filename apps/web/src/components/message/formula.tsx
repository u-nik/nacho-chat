import { useQuery } from "@tanstack/react-query";
import { type RefObject, useRef } from "react";
import type { FormulaElement } from "@/lib/formula-tree";
import { formulaQueries } from "@/lib/queries/formulas";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { FormulaDrawing } from "./formula-drawing";
import { useDrawnWidth } from "./use-drawn-width";
import { useOverflow } from "./use-overflow";
import { usePassingFormula } from "./use-passing-formula";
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

interface FormulaFrameProps {
  ref: RefObject<HTMLSpanElement | null>;
  source: string;
  display: boolean;
  inField: boolean;
  // What it is drawn with; null: its source appears.
  formula: FormulaElement | null;
  // It may still be drawn.
  pending: boolean;
}

function FormulaFrame({ ref, source, display, inField, formula, pending }: FormulaFrameProps) {
  const messages = useMessages();
  const drawing = useRef<HTMLSpanElement>(null);
  useDrawnWidth(drawing, formula);
  const overflows = useOverflow(ref);
  return (
    <span
      ref={ref}
      className={cn(
        // A grid stands on the line of the text also when it cuts off or scrolls; an inline block then stands above it.
        display ? "block w-fit self-start" : formula === null ? "inline-block" : "inline-grid",
        // What a formula draws stays within its own box, because it can move its parts anywhere. Some letters and signs
        // stand a little outside theirs (`f`, a short brace): that much more is shown.
        formula === null ? "max-w-full" : "-m-[0.25em] max-w-[calc(100%+0.5em)] p-[0.25em]",
        overflows ? "overflow-x-auto overflow-y-hidden" : formula !== null && "overflow-clip",
      )}
      data-testid="formula"
      // For copying it into a field (src/lib/rich-text/formula-node.ts).
      data-latex={source}
      data-display={display ? "block" : "inline"}
      data-formula={formula !== null ? "drawn" : pending ? "pending" : "source"}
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
        <span ref={drawing} className="block">
          <FormulaDrawing formula={formula} />
        </span>
      )}
    </span>
  );
}

// A formula: in a message, in the composer and in the dialog that changes one. The tool that reads it loads once the
// first formula is visible. Until then, and if it cannot be read, is too long or takes too long, its source appears as
// it stands in the text (src/lib/formula-runner.ts).
export function Formula({ source, display, drawn = true, inField = false }: FormulaProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const readable = drawn && source.trim() !== "";
  const seen = useSeen(ref, readable);
  const query = inField ? formulaQueries.written(source, display) : formulaQueries.formula(source, display);
  const { data, isPending } = useQuery({ ...query, enabled: seen && readable });
  const formula = readable ? (data ?? null) : null;
  return <FormulaFrame ref={ref} {...{ source, display, inField, formula }} pending={readable && isPending} />;
}

// The same formula for a text that must not outlast the component that shows it: no query learns of it.
export function PassingFormula({ source, display, drawn = true }: Omit<FormulaProps, "inField">) {
  const ref = useRef<HTMLSpanElement>(null);
  const readable = drawn && source.trim() !== "";
  const seen = useSeen(ref, readable);
  const read = usePassingFormula(source, display, seen && readable);
  const formula = readable ? (read ?? null) : null;
  return (
    <FormulaFrame
      ref={ref}
      {...{ source, display, formula }}
      inField={false}
      pending={readable && read === undefined}
    />
  );
}
