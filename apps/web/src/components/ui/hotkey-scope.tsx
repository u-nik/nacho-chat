import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { type ReactNode, useId } from "react";

// A dialog, a menu or a popover has the keyboard to itself: while it is open, the keyboard shortcuts of the page below
// are paused. Every open layer gets its own scope, so that one can open from within another.
export function HotkeyScope({ children }: { children: ReactNode }) {
  const id = useId();
  return (
    <HotkeysProvider scope={`layer-${id}`} exclusive>
      {children}
    </HotkeysProvider>
  );
}
