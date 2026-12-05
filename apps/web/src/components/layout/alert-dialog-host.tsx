import { useEffect } from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { alertStore, cancelAlerts, settleAlert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";
import { Area } from "./area";

// Zeichnet die Rückfragen aus `alert(...)`; steht einmal in den Providern, unter einer eigenen Fehlergrenze.
export function AlertDialogHost() {
  return (
    <Area fallback={(_error, retry) => <AlertDialogFailure onRecovered={retry} />}>
      <AlertDialogs />
    </Area>
  );
}

// Kann eine Rückfrage nicht gezeichnet werden, gilt sie als abgebrochen: Nichts läuft ohne Bestätigung, und die nächste Rückfrage findet die Fläche frei.
function AlertDialogFailure({ onRecovered }: { onRecovered: () => void }) {
  const messages = useMessages();
  const { title, text } = messages.dialogFailed;
  useEffect(() => {
    cancelAlerts();
    // Die feste Kennung hält die Meldung einzeln, auch wenn der Effekt mehrfach läuft.
    toast.error(title, { id: "dialog-failed", description: text, testId: "toast-dialog-failed" });
    onRecovered();
  }, [title, text, onRecovered]);
  return null;
}

function AlertDialogs() {
  const messages = useMessages();
  const request = useStore(alertStore, (state) => state.requests[0]);
  return (
    <AlertDialog
      open={request !== undefined}
      onOpenChange={(open) => {
        // Escape und „Abbrechen“; nach „Bestätigen“ ist die Rückfrage schon beantwortet und der Aufruf wirkungslos.
        if (!open && request !== undefined) {
          settleAlert(request.id, false);
        }
      }}
    >
      {request !== undefined && (
        <AlertDialogContent data-testid="alert-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{request.title}</AlertDialogTitle>
            <AlertDialogDescription>{request.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="alert-cancel">{request.cancel ?? messages.common.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant={request.tone === "danger" ? "danger" : "primary"}
              onClick={() => settleAlert(request.id, true)}
              data-testid="alert-confirm"
            >
              {request.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
