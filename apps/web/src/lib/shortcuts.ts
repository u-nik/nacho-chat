interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  // AltGr gilt unter Windows als Strg+Alt und schreibt doch Zeichen (`@`, `€`).
  getModifierState?: (key: string) => boolean;
}

const FUNCTION_KEY = /^F\d{1,2}$/u;

// Ob eine Taste so gedrückt wurde, dass sie als Tastenkürzel nicht taugt: Sie fehlte beim Schreiben oder beim Bedienen. Strg oder Meta genügen; Alt genügt nur mit einer Taste, die nichts schreibt (Pfeile, Enter, Tab), denn auf dem Mac schreibt Wahl mit einem Buchstaben ein Zeichen, unter Windows AltGr. Funktionstasten schreiben und bedienen nichts.
export function needsModifier(press: KeyPress): boolean {
  if (FUNCTION_KEY.test(press.key)) {
    return false;
  }
  const writes = [...press.key].length === 1;
  if (press.getModifierState?.("AltGraph") === true) {
    return writes;
  }
  if (press.ctrlKey || press.metaKey) {
    return false;
  }
  return !press.altKey || writes;
}

// Enter und Leertaste lösen eine Schaltfläche aus, solange keine Zusatztaste gedrückt ist.
export function activates(press: KeyPress): boolean {
  return !press.ctrlKey && !press.altKey && !press.metaKey && (press.key === "Enter" || press.key === " ");
}
