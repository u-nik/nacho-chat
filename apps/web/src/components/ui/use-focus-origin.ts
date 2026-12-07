import { createContext, use, useState } from "react";
import { focusOrigin } from "@/lib/focus";

interface Origin {
  open: boolean;
  element: HTMLElement | null;
}

// Das Element, von dem der umgebende Dialog ausging; der Inhalt des Dialogs gibt den Fokus beim Schließen dorthin zurück.
export const FocusOriginContext = createContext<HTMLElement | null>(null);

export function useDialogOrigin(): HTMLElement | null {
  return use(FocusOriginContext);
}

// Merkt sich, welches Element beim Öffnen eines Dialogs den Fokus hat, und hält es bis nach dem Schließen: Der Fokus kehrt erst zurück, wenn der Inhalt entfernt ist.
export function useFocusOrigin(open: boolean | undefined): HTMLElement | null {
  const [origin, setOrigin] = useState<Origin>({ open: false, element: null });
  const isOpen = open === true;
  if (origin.open !== isOpen) {
    setOrigin({ open: isOpen, element: isOpen ? focusOrigin(document.activeElement) : origin.element });
  }
  return origin.element;
}
