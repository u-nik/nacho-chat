import { type ReactNode, useCallback, useMemo, useRef } from "react";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";
import { FormDialogContext, type FormDialogGuard, useFormDialogGuard } from "./form-dialog-context";

interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  testId: string;
  // Wird erst mit dem Öffnen eingehängt: Jeder neue Dialog beginnt mit leerem Zustand.
  children: ReactNode;
}

const IDLE: FormDialogGuard = { dirty: false, busy: false };

// Steht statt eines Inhalts, der nicht gezeichnet werden kann. Seine Eingaben sind verloren: Schließen fragt nicht mehr nach.
function FormDialogFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  useFormDialogGuard(IDLE);
  return <ErrorPanel error={error} onRetry={onRetry} />;
}

// Dialog mit einem Formular: Schließen mit ungespeicherten Eingaben fragt nach, während des Speicherns bleibt er offen.
export function FormDialog({ open, onOpenChange, title, description, testId, children }: FormDialogProps) {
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
      <DialogContent closeLabel={messages.common.close} data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <FormDialogContext value={controls}>
          {/* Scheitert der Inhalt, bleiben der Dialog und die Seite dahinter bedienbar. */}
          <Area fallback={(error, retry) => <FormDialogFailure error={error} onRetry={retry} />}>{children}</Area>
        </FormDialogContext>
      </DialogContent>
    </Dialog>
  );
}
