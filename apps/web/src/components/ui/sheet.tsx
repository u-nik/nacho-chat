import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { returnFocus } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";
import { Dialog } from "./dialog";
import { HotkeyScope } from "./hotkey-scope";
import { useDialogOrigin } from "./use-focus-origin";

// A sheet is a dialog that slides in from an edge of the window: the navigation drawer from the left, pickers from the
// bottom. Like a dialog it is a layer, holds back the page's keyboard shortcuts and returns focus on closing.
export function Sheet(props: ComponentProps<typeof Dialog>) {
  return <Dialog {...props} />;
}

// Both sides stay inside the visible area (`--app-*`). The bottom one keeps its content out of the device's frame; the
// left one, the navigation drawer, leaves that to its content, whose shell reaches into the frame as the app's does.
// The left one slides in, the bottom one rises (DESIGN.md, Focus and motion).
const SIDES = {
  left: "top-(--app-top) left-0 h-(--app-height) w-80 max-w-[calc(100%-3rem)] border-r data-[state=open]:animate-drawer",
  bottom:
    "bottom-viewport left-0 max-h-[calc(var(--app-height)*0.85)] w-full rounded-t-surface border-t pr-safe pb-safe pl-safe data-[state=open]:animate-sheet",
} as const;

interface SheetContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  side: keyof typeof SIDES;
  // Label of the close button; null: without a button, where a selection, Escape or a tap outside closes it.
  closeLabel: string | null;
}

export function SheetContent({ side, closeLabel, className, children, onCloseAutoFocus, ...props }: SheetContentProps) {
  const origin = useDialogOrigin();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="sheet-overlay"
        className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-dim"
      />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "fixed z-50 flex flex-col overflow-hidden border-border bg-surface text-foreground shadow-raised",
          SIDES[side],
          className,
        )}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          returnFocus(event, origin);
        }}
        {...props}
      >
        <HotkeyScope>{children}</HotkeyScope>
        {closeLabel !== null && (
          <DialogPrimitive.Close
            data-slot="sheet-close"
            aria-label={closeLabel}
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "absolute top-3 right-3 text-muted")}
          >
            <X aria-hidden="true" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="sheet-title" className={cn("text-heading", className)} {...props} />;
}

export function SheetDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-caption text-muted", className)}
      {...props}
    />
  );
}
