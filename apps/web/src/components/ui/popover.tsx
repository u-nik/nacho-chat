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
  // A popover that takes focus holds back the page's keyboard shortcuts like a dialog. A list that merely runs
  // alongside a text field does not: there the person keeps typing.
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
          // It opens from its trigger and closes at once (DESIGN.md, Focus and motion).
          "z-50 w-72 origin-(--radix-popover-content-transform-origin) rounded-surface border border-border bg-surface p-4 text-foreground shadow-raised data-[state=open]:animate-open",
          className,
        )}
        {...props}
      >
        {keepsHotkeys ? <HotkeyScope>{children}</HotkeyScope> : children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}
