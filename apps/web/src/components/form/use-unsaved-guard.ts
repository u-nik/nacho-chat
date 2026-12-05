import { useBlocker } from "@tanstack/react-router";
import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";

interface LeaveTexts {
  title: string;
  text: string;
  confirm: string;
  cancel: string;
}

// Fragt nach, bevor ein Seitenwechsel oder das Schließen des Tabs etwas verwirft: ungespeicherte Eingaben oder das, was `texts` nennt.
export function useUnsavedGuard(dirty: boolean, texts?: LeaveTexts): void {
  const messages = useMessages();
  const { title, text, confirm, cancel } = texts ?? messages.leavePage;
  useBlocker({
    disabled: !dirty,
    enableBeforeUnload: dirty,
    shouldBlockFn: async () => {
      const leave = await alert({ title, description: text, confirm, cancel });
      return !leave;
    },
  });
}
