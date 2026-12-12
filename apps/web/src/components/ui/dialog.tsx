import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { focusFirstIn, returnFocus } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";
import { HotkeyScope } from "./hotkey-scope";
import { FocusOriginContext, useDialogOrigin, useFocusOrigin } from "./use-focus-origin";
import { useLayer } from "./use-layer";

// A dialog is a layer: the browser's back button closes it. Also the base of `Sheet`.
export function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  const { open, onOpenChange } = props;
  const origin = useFocusOrigin(open);
  useLayer(open === true, () => onOpenChange?.(false));
  return (
    <FocusOriginContext value={origin}>
      <DialogPrimitive.Root data-slot="dialog" {...props} />
    </FocusOriginContext>
  );
}

export function DialogTrigger(props: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

export function DialogClose(props: ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

// Below 640 px a dialog takes the whole visible area inside the device's frame; the overlay fills the frame around it
// in the dialog's color.
const FULL_SCREEN = "max-sm:fill-viewport max-sm:rounded-none max-sm:border-0 max-sm:shadow-none";

interface DialogContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  // Label of the close button; the primitive itself contains no texts. null: without a button, where a selection,
  // Escape or a click outside closes it.
  closeLabel: string | null;
  // Where focus goes on closing if the element that opened the dialog has disappeared meanwhile: to the first usable
  // element in it, or to the element itself if nothing in it accepts focus (with tabIndex -1). Without it, focus is then
  // at the start of the document.
  fallbackFocus?: (() => HTMLElement | null) | undefined;
}

export function DialogContent({
  className,
  children,
  closeLabel,
  fallbackFocus,
  onCloseAutoFocus,
  ...props
}: DialogContentProps) {
  const origin = useDialogOrigin();
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="dialog-overlay"
        className="fixed inset-0 z-50 bg-overlay max-sm:bg-surface data-[state=open]:animate-dim"
      />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-3rem)] w-[calc(100%-3rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-6 overflow-y-auto rounded-surface border border-border bg-surface p-6 shadow-raised data-[state=open]:animate-open",
          FULL_SCREEN,
          className,
        )}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (!event.defaultPrevented && fallbackFocus !== undefined && origin !== null && !origin.isConnected) {
            event.preventDefault();
            const fallback = fallbackFocus();
            focusFirstIn(fallback);
            if (fallback !== null && !fallback.contains(document.activeElement)) {
              fallback.focus();
            }
            return;
          }
          returnFocus(event, origin);
        }}
        {...props}
      >
        <HotkeyScope>{children}</HotkeyScope>
        {closeLabel !== null && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            aria-label={closeLabel}
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "absolute top-4 right-4 text-muted")}
          >
            <X aria-hidden="true" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-2 pr-8", className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex flex-wrap justify-end gap-3", className)} {...props} />;
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("text-title", className)} {...props} />;
}

export function DialogDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-body text-muted", className)}
      {...props}
    />
  );
}
