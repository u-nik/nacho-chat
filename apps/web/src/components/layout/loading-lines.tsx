import { cn } from "@/lib/utils";

interface LoadingLinesProps {
  // What is loading, for screen readers: the lines themselves say nothing.
  label: string;
  testId: string;
  rows?: number;
  // A circle before each row where the rows will show avatars: 24 px in the sidebar, 40 px in the history.
  avatar?: "sm" | "md";
  lines?: 1 | 2;
  className?: string;
}

// The widths of the rows' last lines, varied so that they do not read as a table.
const WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-5/6", "w-2/5", "w-3/5"];

// Stand-ins for content that is loading (DESIGN.md, Spacing and sizes): rows of lines on `surface-raised`. The status
// text next to them is there for screen readers only.
export function LoadingLines({ label, testId, rows = 3, avatar, lines = 2, className }: LoadingLinesProps) {
  return (
    <div className={cn("flex flex-col", avatar === "sm" ? "gap-0" : "gap-4", className)}>
      <p role="status" className="sr-only" data-testid={testId}>
        {label}
      </p>
      {WIDTHS.slice(0, rows).map((width) => (
        <div
          key={width}
          aria-hidden="true"
          className={cn("flex gap-3", avatar === "sm" ? "h-9 items-center gap-2 px-2" : "items-start")}
        >
          {avatar !== undefined && <span className={cn("skeleton shrink-0", avatar === "sm" ? "size-6" : "size-10")} />}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {lines === 2 && <span className="skeleton mt-1 h-3 w-32 max-w-full" />}
            <span className={cn("skeleton h-3", width)} />
          </div>
        </div>
      ))}
    </div>
  );
}
