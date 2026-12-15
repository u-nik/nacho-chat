import { deepEqual, useBlocker } from "@tanstack/react-router";
import { alert } from "@/lib/alertdialog";
import { useMessages } from "@/messages";

interface LeaveTexts {
  title: string;
  text: string;
  confirm: string;
  cancel: string;
}

// Asks first before a page change or closing the tab discards something: unsaved input or whatever `texts` names. A
// step within the same view (the back button closing a dialog or the navigation drawer) keeps the input and does not ask.
export function useUnsavedGuard(dirty: boolean, texts?: LeaveTexts): void {
  const messages = useMessages();
  const { title, text, confirm, cancel } = texts ?? messages.leavePage;
  useBlocker({
    disabled: !dirty,
    enableBeforeUnload: dirty,
    shouldBlockFn: async ({ current, next }) => {
      if (current.pathname === next.pathname && deepEqual(current.search, next.search)) {
        return false;
      }
      const leave = await alert({ title, description: text, confirm, cancel });
      return !leave;
    },
  });
}
