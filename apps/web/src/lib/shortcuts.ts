interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  // AltGr gilt unter Windows als Strg+Alt und schreibt doch Zeichen (`@`, `€`).
  getModifierState?: (key: string) => boolean;
}

const FUNCTION_KEY = /^F\d{1,2}$/u;

// Was der Browser statt eines Zeichens meldet, wenn die Taste doch schreibt: eine Tottaste (Wahl+E auf dem Mac beginnt einen Akzent), eine Eingabemethode, eine unbekannte Taste.
const WRITES_UNSEEN = ["Dead", "Process", "Unidentified"];

// Ob eine Taste so gedrückt wurde, dass sie als Tastenkürzel nicht taugt: Sie fehlte beim Schreiben oder beim Bedienen. Strg oder Meta genügen; Alt genügt nur mit einer Taste, die nichts schreibt (Pfeile, Enter, Tab), denn auf dem Mac schreibt Wahl mit einem Buchstaben ein Zeichen, unter Windows AltGr. Funktionstasten schreiben und bedienen nichts.
export function needsModifier(press: KeyPress): boolean {
  if (FUNCTION_KEY.test(press.key) || press.metaKey) {
    return false;
  }
  const writes = [...press.key].length === 1 || WRITES_UNSEEN.includes(press.key);
  // Vor Strg gefragt: AltGr meldet sich als Strg+Alt. Mit Meta schreibt auch AltGr nichts; manche Browser melden die Wahltaste des Mac ebenfalls so.
  if (press.getModifierState?.("AltGraph") === true) {
    return writes;
  }
  if (press.ctrlKey) {
    return false;
  }
  return !press.altKey || writes;
}

// Enter und Leertaste lösen eine Schaltfläche aus, solange keine Zusatztaste gedrückt ist.
export function activates(press: KeyPress): boolean {
  return !press.ctrlKey && !press.altKey && !press.metaKey && (press.key === "Enter" || press.key === " ");
}
