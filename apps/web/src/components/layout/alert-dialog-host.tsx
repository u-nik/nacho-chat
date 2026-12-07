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

// Renders the confirmation prompts from `alert(...)`; placed once in the providers, under its own error boundary.
export function AlertDialogHost() {
  return (
    <Area fallback={(_error, retry) => <AlertDialogFailure onRecovered={retry} />}>
      <AlertDialogs />
    </Area>
  );
}

// If a confirmation prompt cannot be rendered, it counts as cancelled: nothing runs without confirmation, and the next
// confirmation prompt finds the surface free.
function AlertDialogFailure({ onRecovered }: { onRecovered: () => void }) {
  const messages = useMessages();
  const { title, text } = messages.dialogFailed;
  useEffect(() => {
    cancelAlerts();
    // The fixed ID keeps the message single, even if the effect runs several times.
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
        // Escape and "Cancel"; after "Confirm" the confirmation prompt is already answered and the call has no effect.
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
