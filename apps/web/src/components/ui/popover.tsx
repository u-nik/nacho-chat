import { Popover as PopoverPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { HotkeyScope } from "./hotkey-scope";

export function Popover(props: ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

export function PopoverTrigger(props: ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

export function PopoverAnchor(props: ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

interface PopoverContentProps extends ComponentProps<typeof PopoverPrimitive.Content> {
  // Ein Popover, das den Fokus nimmt, hält die Tastenkürzel der Seite auf wie ein Dialog. Eine Liste, die neben einem Textfeld nur mitläuft, tut das nicht: Dort schreibt die Person weiter.
  keepsHotkeys?: boolean;
}

export function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  collisionPadding = 8,
  keepsHotkeys = true,
  children,
  ...props
}: PopoverContentProps) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 w-72 rounded-surface border border-border bg-surface p-4 text-foreground shadow-raised",
          className,
        )}
        {...props}
      >
        {keepsHotkeys ? <HotkeyScope>{children}</HotkeyScope> : children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}
