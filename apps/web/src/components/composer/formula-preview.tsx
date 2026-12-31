import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { FormulaDrawing } from "@/components/message/formula-drawing";
import { useOverflow } from "@/components/message/use-overflow";
import { formulaQueries } from "@/lib/queries/formulas";
import { useMessages } from "@/messages";

interface FormulaPreviewProps {
  // Empty: there is nothing to draw.
  source: string;
  display: boolean;
  labelledBy: string;
}

// How a formula looks while it is written. The last one that could be read stays until the next one is.
export function FormulaPreview({ source, display, labelledBy }: FormulaPreviewProps) {
  const texts = useMessages().composer.format;
  const ref = useRef<HTMLDivElement>(null);
  const { data, isError, isPlaceholderData } = useQuery({
    ...formulaQueries.written(source, display),
    enabled: source !== "",
    placeholderData: keepPreviousData,
  });
  const overflows = useOverflow(ref);
  const formula = source === "" ? undefined : data;
  return (
    <div
      ref={ref}
      className="flex min-h-12 items-center overflow-x-auto rounded-control border border-border bg-surface-raised px-3 py-2"
      data-testid="format-formula-preview"
      data-formula={formula == null ? "none" : isPlaceholderData ? "pending" : "drawn"}
      {...(overflows ? { role: "group", tabIndex: 0, "aria-labelledby": labelledBy } : {})}
    >
      {formula != null ? (
        <FormulaDrawing formula={formula} />
      ) : (
        <p role="status" className="text-caption text-muted">
          {isError ? texts.formulaFailed : formula === null ? texts.formulaUnreadable : texts.formulaPreviewEmpty}
        </p>
      )}
    </div>
  );
}
