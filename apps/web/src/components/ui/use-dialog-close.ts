import { createContext, use } from "react";

// Closes the surrounding dialog or sheet, as its own button would: a form with unsaved input asks first.
export const DialogCloseContext = createContext<(() => void) | null>(null);

// For what leads out of a dialog it may stand in or not; outside of one it does nothing.
export function useDialogClose(): () => void {
  const close = use(DialogCloseContext);
  return () => close?.();
}
