import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// Pressed, a button gives way a little (DESIGN.md, Focus and motion).
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-control text-label whitespace-nowrap transition duration-(--dur-1) motion-safe:active:scale-96 pointer-coarse:min-h-touch pointer-coarse:min-w-touch disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-foreground hover:bg-accent-hover",
        secondary: "border border-border bg-surface text-foreground hover:bg-surface-raised",
        // Beside a primary action, or a way out of a failure: a border in `control`, no surface of its own.
        outline: "border border-control text-foreground hover:bg-surface-raised",
        ghost: "text-foreground hover:bg-surface-raised",
        danger: "bg-danger text-danger-foreground hover:bg-danger-hover",
        dangerGhost: "text-danger hover:bg-danger/10",
      },
      size: {
        sm: "h-8 px-3",
        md: "h-10 px-4",
        lg: "h-12 px-6",
        icon: "size-8",
        // The buttons of the Space rail: only an icon, as large as a Space's icon.
        iconLg: "size-10",
        // The narrow second half of a split button next to an `iconLg` one.
        iconLgNarrow: "h-10 w-7 px-0",
      },
      // Two buttons that read as one, a split button: the first and the second half.
      join: {
        none: "",
        start: "rounded-e-none",
        end: "rounded-s-none border-s border-surface",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
      join: "none",
    },
  },
);

type ButtonProps = ComponentProps<"button"> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, join, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size, join }), className)} {...props} />;
}
