import { type RefObject, useEffect, useRef } from "react";

// What the conversation's view gives the button of a column beside the history (the pinned messages, the files): the
// column's state and how it toggles.
export interface ColumnControl {
  // Whether the column is open next to the history.
  open: boolean;
  toggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  // Whether the button takes focus once it is in place: after the column it opened closes.
  takeFocus: () => boolean;
}

// The ref of the button for a column: once the column has closed, the button takes focus back from it. Without a column
// (`null`), an ordinary ref.
export function useColumnButton(control: ColumnControl | null): RefObject<HTMLButtonElement | null> {
  const own = useRef<HTMLButtonElement>(null);
  const buttonRef = control?.buttonRef ?? own;
  const open = control?.open ?? false;
  const takeFocus = control?.takeFocus;
  // Mounted anew too: in a narrow window the column stands in place of the conversation.
  useEffect(() => {
    if (!open && takeFocus?.() === true) {
      buttonRef.current?.focus();
    }
  }, [open, takeFocus, buttonRef]);
  return buttonRef;
}
