import { cn } from "@/lib/utils";
import type { ThemeColors } from "@/types";

// Four colors as a person picks them, small: the navigation with its selected entry, the background with the accent.
// The only place that shows colors that are no tokens: they are what is being chosen (DESIGN.md).
export function ColorSwatch({ colors, className }: { colors: ThemeColors; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("flex h-12 w-full overflow-hidden rounded-control border border-border", className)}
    >
      <span className="flex w-2/5 flex-col justify-center gap-1 px-1" style={{ backgroundColor: colors.navigation }}>
        <span className="h-2 rounded-full" style={{ backgroundColor: colors.selected }} />
        <span className="h-2" />
      </span>
      <span className="flex flex-1 items-end justify-end p-1" style={{ backgroundColor: colors.background }}>
        <span className="size-3 rounded-full" style={{ backgroundColor: colors.accent }} />
      </span>
    </span>
  );
}
