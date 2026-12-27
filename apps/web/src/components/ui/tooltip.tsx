import { Tooltip as TooltipPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const OPEN_DELAY_MS = 300;

// What a control says beyond what it shows: on hover, with keyboard focus, and where the caller opens it (`open`) on a
// tap. For a word that names an icon, `title` is enough.
export function Tooltip(props: ComponentProps<typeof TooltipPrimitive.Root>) {
  return (
    <TooltipPrimitive.Provider delayDuration={OPEN_DELAY_MS}>
      <TooltipPrimitive.Root data-slot="tooltip" {...props} />
    </TooltipPrimitive.Provider>
  );
}

export function TooltipTrigger(props: ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

export function TooltipContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          // Like every floating surface, it opens from its trigger and closes at once (DESIGN.md, Focus and motion).
          "z-50 max-w-72 origin-(--radix-tooltip-content-transform-origin) rounded-control border border-border bg-surface px-3 py-2 text-label text-foreground shadow-raised data-[state=delayed-open]:animate-open data-[state=instant-open]:animate-open",
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
