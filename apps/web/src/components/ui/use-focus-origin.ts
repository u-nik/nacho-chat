import { createContext, use, useState } from "react";
import { focusOrigin } from "@/lib/focus";

interface Origin {
  open: boolean;
  element: HTMLElement | null;
}

// The element the surrounding dialog started from; the dialog's content returns focus there on closing.
export const FocusOriginContext = createContext<HTMLElement | null>(null);

export function useDialogOrigin(): HTMLElement | null {
  return use(FocusOriginContext);
}

// Remembers which element has focus when a dialog opens, and holds on to it until after closing: focus returns only
// once the content is removed.
export function useFocusOrigin(open: boolean | undefined): HTMLElement | null {
  const [origin, setOrigin] = useState<Origin>({ open: false, element: null });
  const isOpen = open === true;
  if (origin.open !== isOpen) {
    setOrigin({ open: isOpen, element: isOpen ? focusOrigin(document.activeElement) : origin.element });
  }
  return origin.element;
}
