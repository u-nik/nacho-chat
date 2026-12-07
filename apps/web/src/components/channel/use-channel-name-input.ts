import { type ChangeEvent, useLayoutEffect, useRef } from "react";
import { normalizeChannelName } from "@/lib/channels";

interface Caret {
  input: HTMLInputElement;
  position: number;
}

// Die Tipphilfe am Feld für den Namen eines Channels. Schreibt sie die Eingabe um, bleibt die Schreibmarke, wo die Person tippt, statt ans Ende zu springen.
export function useChannelNameInput(onChange: (name: string) => void): (event: ChangeEvent<HTMLInputElement>) => void {
  const pending = useRef<Caret | null>(null);

  // Gleich nach dem Zeichnen steht der umgeschriebene Wert im Feld: Die Schreibmarke kommt zurück, bevor die nächste Taste eintrifft.
  useLayoutEffect(() => {
    const caret = pending.current;
    if (caret !== null) {
      pending.current = null;
      caret.input.setSelectionRange(caret.position, caret.position);
    }
  });

  return (event) => {
    const input = event.target;
    const typed = input.value;
    const name = normalizeChannelName(typed);
    const caret = input.selectionStart;
    if (name !== typed && caret !== null) {
      pending.current = { input, position: normalizeChannelName(typed.slice(0, caret)).length };
    }
    onChange(name);
  };
}
