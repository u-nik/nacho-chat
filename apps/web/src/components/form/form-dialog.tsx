import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { Area } from "@/components/layout/area";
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
import { FormDialogContext, type FormDialogGuard } from "./form-dialog-context";

interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  // null: the content has a `DialogDescription` of its own, for example one per tab.
  description: ReactNode;
  // `md` for one or two short fields, `xl` for lists, several fields and settings (DESIGN.md, Spacing and sizes).
  size: Exclude<DialogSize, "lg">;
  // Keeps its height whatever the content needs: tabs stay where they are while one changes between them.
  tall?: boolean;
  testId: string;
  // Where focus goes on closing if the element that opened the dialog has disappeared (DialogContent).
  fallbackFocus?: () => HTMLElement | null;
  // Decides where focus goes on closing instead of the element that opened the dialog (`preventDefault`), for example
  // when that element is disabled after saving.
  onCloseAutoFocus?: (event: Event) => void;
  // Mounted only on opening: every new dialog starts with an empty state.
  children: ReactNode;
}

// Dialog with a form: closing with unsaved input asks first; while saving, it stays open.
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  size,
  tall = false,
  testId,
  fallbackFocus,
  onCloseAutoFocus,
  children,
}: FormDialogProps) {
  const messages = useMessages();
  const guards = useRef(new Map<string, FormDialogGuard>());
  const [unsaved, setUnsaved] = useState(false);
  const asking = useRef(false);

  const close = useCallback(() => {
    guards.current.clear();
    setUnsaved(false);
    onOpenChange(false);
  }, [onOpenChange]);

  const report = useCallback((source: string, guard: FormDialogGuard | null) => {
    if (guard === null) {
      guards.current.delete(source);
    } else {
      guards.current.set(source, guard);
    }
    setUnsaved(Array.from(guards.current.values()).some(({ dirty }) => dirty));
  }, []);

  const isHeldBeside = useCallback(
    (source: string) =>
      Array.from(guards.current).some(([name, { dirty, busy }]) => name !== source && (dirty || busy)),
    [],
  );

  const mayLeave = useCallback(async (): Promise<boolean> => {
    const reports = Array.from(guards.current.values());
    if (asking.current || reports.some(({ busy }) => busy)) {
      return false;
    }
    if (!reports.some(({ dirty }) => dirty)) {
      return true;
    }
    asking.current = true;
    const discard = await alert({
      title: messages.discard.title,
      description: messages.discard.text,
      confirm: messages.discard.confirm,
      cancel: messages.discard.cancel,
    });
    asking.current = false;
    return discard;
  }, [messages]);

  const controls = useMemo(
    () => ({ close, mayLeave, report, isHeldBeside, unsaved }),
    [close, mayLeave, report, isHeldBeside, unsaved],
  );

  const requestClose = async () => {
    // With nothing to ask about at once, not a moment later: the step back that closes it looks for the dialog again.
    const held = Array.from(guards.current.values()).some(({ dirty, busy }) => dirty || busy);
    if (!held || (await mayLeave())) {
      close();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void requestClose())}>
      <DialogContent
        closeLabel={messages.common.close}
        size={size}
        className={tall ? "sm:h-160" : undefined}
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
          {description !== null && <DialogDescription>{description}</DialogDescription>}
          <FormDialogContext value={controls}>
            {/* If the content fails, the dialog and the page behind it stay usable. Its input is lost, and what it
                reported with it: closing no longer asks first. */}
            <Area>{children}</Area>
          </FormDialogContext>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
