import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { type ReactNode, useId } from "react";

// Ein Dialog hat die Tastatur für sich: Solange er offen ist, ruhen die Tastenkürzel der Seite darunter. Jeder offene Dialog bekommt seinen eigenen Bereich, damit einer aus dem anderen heraus öffnen kann.
export function HotkeyScope({ children }: { children: ReactNode }) {
  const id = useId();
  return (
    <HotkeysProvider scope={`dialog-${id}`} exclusive>
      {children}
    </HotkeysProvider>
  );
}
