import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { type ReactNode, useId } from "react";

// Ein Dialog, ein Menü oder ein Popover hat die Tastatur für sich: Solange es offen ist, ruhen die Tastenkürzel der Seite darunter. Jede offene Ebene bekommt ihren eigenen Bereich, damit eine aus der anderen heraus öffnen kann.
export function HotkeyScope({ children }: { children: ReactNode }) {
  const id = useId();
  return (
    <HotkeysProvider scope={`layer-${id}`} exclusive>
      {children}
    </HotkeysProvider>
  );
}
