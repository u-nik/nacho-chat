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
import { alertStore, settleAlert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";

// Zeichnet die Rückfragen aus `alert(...)`; steht einmal in den Providern.
export function AlertDialogHost() {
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
