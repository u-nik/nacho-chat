import { type ReactNode, useCallback, useMemo, useRef } from "react";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  type DialogSize,
  DialogTitle,
} from "@/components/ui/dialog";
import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";
import { FormDialogContext, type FormDialogGuard, useFormDialogGuard } from "./form-dialog-context";

interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  // `md` for one or two short fields, `xl` for lists, several fields and settings (DESIGN.md, Spacing and sizes).
  size: Exclude<DialogSize, "lg">;
  testId: string;
  // Where focus goes on closing if the element that opened the dialog has disappeared (DialogContent).
  fallbackFocus?: () => HTMLElement | null;
  // Decides where focus goes on closing instead of the element that opened the dialog (`preventDefault`), for example
  // when that element is disabled after saving.
  onCloseAutoFocus?: (event: Event) => void;
  // Mounted only on opening: every new dialog starts with an empty state.
  children: ReactNode;
}

const IDLE: FormDialogGuard = { dirty: false, busy: false };

// Stands in place of content that cannot be rendered. Its input is lost: closing no longer asks first.
function FormDialogFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  useFormDialogGuard(IDLE);
  return <ErrorPanel error={error} onRetry={onRetry} />;
}

// Dialog with a form: closing with unsaved input asks first; while saving, it stays open.
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  size,
  testId,
  fallbackFocus,
  onCloseAutoFocus,
  children,
}: FormDialogProps) {
  const messages = useMessages();
  const guard = useRef(IDLE);
  const asking = useRef(false);

  const close = useCallback(() => {
    guard.current = IDLE;
    onOpenChange(false);
  }, [onOpenChange]);

  const report = useCallback((next: FormDialogGuard) => {
    guard.current = next;
  }, []);

  const controls = useMemo(() => ({ close, report }), [close, report]);

  const requestClose = async () => {
    if (guard.current.busy || asking.current) {
      return;
    }
    if (guard.current.dirty) {
      asking.current = true;
      const discard = await alert({
        title: messages.discard.title,
        description: messages.discard.text,
        confirm: messages.discard.confirm,
        cancel: messages.discard.cancel,
      });
      asking.current = false;
      if (!discard) {
        return;
      }
    }
    close();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void requestClose())}>
      <DialogContent
        closeLabel={messages.common.close}
        size={size}
        fallbackFocus={fallbackFocus}
        // `data-autofocus` instead of React's autoFocus, which loses against the menu that opened the dialog.
        onOpenAutoFocus={(event) => {
          const preferred =
            event.currentTarget instanceof HTMLElement
              ? event.currentTarget.querySelector<HTMLElement>("[data-autofocus]")
              : null;
          preferred?.focus();
          if (preferred !== null && document.activeElement === preferred) {
            event.preventDefault();
            if (preferred instanceof HTMLInputElement) {
              preferred.select();
            }
          }
        }}
        onCloseAutoFocus={(event) => onCloseAutoFocus?.(event)}
        data-testid={testId}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{description}</DialogDescription>
          <FormDialogContext value={controls}>
            {/* If the content fails, the dialog and the page behind it stay usable. */}
            <Area fallback={(error, retry) => <FormDialogFailure error={error} onRetry={retry} />}>{children}</Area>
          </FormDialogContext>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
