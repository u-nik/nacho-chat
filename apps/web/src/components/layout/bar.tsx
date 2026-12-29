import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { BAR_FRAME } from "./frame";
import { useWideLayout } from "./use-wide-layout";

const TONES = {
  muted: "text-muted",
  success: "text-success",
  warning: "text-warning",
};

interface BarProps extends Omit<ComponentProps<"section">, "className"> {
  // What the bar is about: said by its icon and the icon's color, never by the bar's surface or border.
  icon: LucideIcon;
  tone: keyof typeof TONES;
}

// A bar above the content (DESIGN.md, Spacing and sizes): in the wide layout a panel like those below it, in the narrow
// one a strip of the full width with a line below it. It holds the text and then the buttons, if there are any. The
// text says with its `basis-*` how much room it needs next to them; with less, the buttons go below it.
export function Bar({ icon: Icon, tone, children, ...props }: BarProps) {
  const wide = useWideLayout();
  return (
    <section
      className={cn(
        "panel flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2",
        wide && BAR_FRAME,
      )}
      {...props}
    >
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", TONES[tone])} />
      {children}
    </section>
  );
}
