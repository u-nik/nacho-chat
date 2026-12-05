import { useBlocker } from "@tanstack/react-router";
import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";

// Fragt nach, bevor ungespeicherte Eingaben einer Seite durch einen Seitenwechsel oder das Schließen des Tabs verloren gehen.
export function useUnsavedGuard(dirty: boolean): void {
  const messages = useMessages();
  useBlocker({
    disabled: !dirty,
    enableBeforeUnload: dirty,
    shouldBlockFn: async () => {
      const leave = await alert({
        title: messages.leavePage.title,
        description: messages.leavePage.text,
        confirm: messages.leavePage.confirm,
        cancel: messages.leavePage.cancel,
      });
      return !leave;
    },
  });
}
