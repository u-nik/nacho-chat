import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { returnFocus } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";
import { DIALOG_BODY, DIALOG_BOX, DIALOG_FRAME, DIALOG_HEADER } from "./dialog-layout";
import { HotkeyScope } from "./hotkey-scope";
import { DialogCloseContext } from "./use-dialog-close";
import { useFocusInView } from "./use-focus-in-view";
import { FocusOriginContext, useDialogOrigin, useFocusOrigin } from "./use-focus-origin";
import { useLayer } from "./use-layer";
import { useRefusalInView } from "./use-refusal-in-view";

// A dialog is a layer: the browser's back button closes it. Also the base of `Sheet`.
export function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  const { open, onOpenChange } = props;
  const origin = useFocusOrigin(open);
  const close = () => onOpenChange?.(false);
  useLayer(open === true, close);
  return (
    <FocusOriginContext value={origin}>
      <DialogCloseContext value={close}>
        <DialogPrimitive.Root data-slot="dialog" {...props} />
      </DialogCloseContext>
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

// How wide a dialog gets from 640 px on (DESIGN.md, Spacing and sizes): `md` for a prompt and for one or two short
// fields, `xl` for lists, several fields and settings. `lg` belongs to the quick switcher.
const SIZES = { md: "max-w-md", lg: "max-w-lg", xl: "max-w-xl" } as const;

export type DialogSize = keyof typeof SIZES;

interface DialogContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  // Label of the close button; the primitive itself contains no texts. null: without a button, where a selection,
  // Escape or a click outside closes it.
  closeLabel: string | null;
  size: DialogSize;
  // Where focus goes on closing if the element that opened the dialog has disappeared meanwhile: to the first usable
  // element in it, or to the element itself if nothing in it accepts focus (with tabIndex -1). Without it, focus is then
  // at the start of the document.
  fallbackFocus?: (() => HTMLElement | null) | undefined;
}

export function DialogContent({
  className,
  children,
  closeLabel,
  size,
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
        className={cn(DIALOG_BOX, SIZES[size], FULL_SCREEN, className)}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          returnFocus(event, origin, fallbackFocus);
        }}
        {...props}
      >
        <div data-slot="dialog-frame" className={DIALOG_FRAME}>
          <HotkeyScope>{children}</HotkeyScope>
          {closeLabel !== null && (
            <DialogPrimitive.Close
              data-slot="dialog-close"
              aria-label={closeLabel}
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon" }),
                "absolute top-4 right-4 text-muted low:top-2 low:right-2",
              )}
            >
              <X aria-hidden="true" />
            </DialogPrimitive.Close>
          )}
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

// The title, with whatever stays in view above the content next to it.
export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn(DIALOG_HEADER, className)} {...props} />;
}

// What stands above everything that changes in the content, such as tabs: it stays in view while the rest scrolls. On a
// phone, where it would take the room the on-screen keyboard leaves, it scrolls along. It sticks inside the padding of
// the scrolling area: `-top-1` takes it to the edge, or the content would show in the gap above it.
export function DialogTop({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-top"
      className={cn(
        "-top-1 z-10 -mx-1 -mt-1 -mb-2 flex flex-col gap-4 bg-surface px-1 pt-1 pb-2 sm:sticky low:static",
        className,
      )}
      {...props}
    />
  );
}

// The content, the only part that scrolls.
export function DialogBody({ className, ...props }: ComponentProps<"div">) {
  const body = useRef<HTMLDivElement>(null);
  useRefusalInView(body);
  useFocusInView(body);
  return (
    <div
      ref={body}
      data-slot="dialog-body"
      // The buttons at the end of the content bring the distance to the lower edge themselves.
      className={cn(
        DIALOG_BODY,
        "pb-4 has-data-[slot=dialog-footer]:pb-0 sm:has-data-[slot=dialog-top]:scroll-pt-40",
        // With a note, they cover more of what has the focus.
        "has-data-note:scroll-pb-80 sm:has-data-note:scroll-pb-60",
        // Where scrollbars are always shown, tabs would move whenever one of them needs none.
        "has-data-[slot=dialog-top]:[scrollbar-gutter:stable]",
        className,
      )}
      {...props}
    />
  );
}

interface DialogFooterProps extends ComponentProps<"div"> {
  // Why the buttons cannot be used as they are, such as a conflict: stays in view with them.
  note?: ReactNode;
}

// The buttons at the end of a form or a list: they stay at the lower edge while what stands above them scrolls, also
// where the dialog is higher than its content needs. The strip above them covers what scrolls past; it ends at least 4 px
// below the last field, which is what a focus ring takes.
export function DialogFooter({ className, note, children, ...props }: DialogFooterProps) {
  return (
    <div
      data-slot="dialog-footer"
      data-note={note ? "" : undefined}
      className={cn(
        "sticky bottom-0 z-10 -mx-1 mt-auto flex flex-col gap-4 bg-surface px-1 pb-4 before:absolute before:inset-x-0 before:bottom-full before:h-3 before:bg-surface low:static low:before:hidden",
        className,
      )}
      {...props}
    >
      {note}
      <div className="flex flex-wrap justify-end gap-3">{children}</div>
    </div>
  );
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("pr-8 text-title wrap-anywhere", className)}
      {...props}
    />
  );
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
