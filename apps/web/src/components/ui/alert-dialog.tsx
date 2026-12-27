import type { VariantProps } from "class-variance-authority";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import type { ComponentProps } from "react";
import { returnFocus } from "@/lib/focus";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";
import { HotkeyScope } from "./hotkey-scope";
import { FocusOriginContext, useDialogOrigin, useFocusOrigin } from "./use-focus-origin";
import { useLayer } from "./use-layer";

// A confirmation prompt is a layer: the browser's back button cancels it. It stays a card in the middle on a phone too:
// it holds one question, at most one checkbox and two buttons.
export function AlertDialog(props: ComponentProps<typeof AlertDialogPrimitive.Root>) {
  const { open, onOpenChange } = props;
  const origin = useFocusOrigin(open);
  useLayer(open === true, () => onOpenChange?.(false));
  return (
    <FocusOriginContext value={origin}>
      <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
    </FocusOriginContext>
  );
}

interface AlertDialogContentProps extends ComponentProps<typeof AlertDialogPrimitive.Content> {
  // As for a dialog (DialogContent).
  fallbackFocus?: (() => HTMLElement | null) | undefined;
}

export function AlertDialogContent({
  className,
  children,
  fallbackFocus,
  onCloseAutoFocus,
  ...props
}: AlertDialogContentProps) {
  const origin = useDialogOrigin();
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay
        data-slot="alert-dialog-overlay"
        className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-dim"
      />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-3rem)] w-[calc(100%-3rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-6 overflow-y-auto rounded-surface border border-border bg-surface p-6 shadow-raised data-[state=open]:animate-open",
          className,
        )}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          returnFocus(event, origin, fallbackFocus);
        }}
        {...props}
      >
        <HotkeyScope>{children}</HotkeyScope>
      </AlertDialogPrimitive.Content>
    </AlertDialogPrimitive.Portal>
  );
}

export function AlertDialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="alert-dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />;
}

export function AlertDialogFooter({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="alert-dialog-footer" className={cn("flex flex-wrap justify-end gap-3", className)} {...props} />
  );
}

export function AlertDialogTitle({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title data-slot="alert-dialog-title" className={cn("text-title", className)} {...props} />
  );
}

export function AlertDialogDescription({
  className,
  ...props
}: ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn("text-body text-muted", className)}
      {...props}
    />
  );
}

type ActionProps = ComponentProps<typeof AlertDialogPrimitive.Action> &
  Pick<VariantProps<typeof buttonVariants>, "variant">;

export function AlertDialogAction({ className, variant = "primary", ...props }: ActionProps) {
  return (
    <AlertDialogPrimitive.Action
      data-slot="alert-dialog-action"
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  );
}

export function AlertDialogCancel({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return (
    <AlertDialogPrimitive.Cancel
      data-slot="alert-dialog-cancel"
      className={cn(buttonVariants({ variant: "secondary" }), className)}
      {...props}
    />
  );
}
