import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1 rounded-full border px-2 text-caption whitespace-nowrap [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        neutral: "border-border bg-surface-raised text-foreground",
        accent: "border-transparent bg-accent text-accent-foreground",
        muted: "border-border text-muted",
        warning: "border-warning bg-warning/10 text-foreground",
        danger: "border-danger bg-danger/10 text-foreground",
        // Counters (DESIGN.md, Colors): unread messages on the surface, mentions on gradient-primary.
        count: "h-5 min-w-5 justify-center border-border bg-surface px-1 font-semibold text-foreground tabular-nums",
        mention:
          "h-5 min-w-5 justify-center border-transparent px-1 font-semibold text-accent-foreground tabular-nums gradient-primary",
        // What is new: the "New" divider in the history, "2 new" in a thread's summary.
        new: "border-transparent font-semibold text-accent-foreground gradient-primary",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

type BadgeProps = ComponentProps<"span"> & VariantProps<typeof badgeVariants>;

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}
