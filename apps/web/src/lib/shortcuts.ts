interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  // On Windows, AltGr counts as Ctrl+Alt and still types characters (`@`, `€`).
  getModifierState?: (key: string) => boolean;
}

const FUNCTION_KEY = /^F\d{1,2}$/u;

// What the browser reports instead of a character when the key does type: a dead key (Option+E on the Mac starts an
// accent), an input method, an unknown key.
const WRITES_UNSEEN = ["Dead", "Process", "Unidentified"];

// Whether a key was pressed in a way that is no use as a keyboard shortcut: it would be missing when typing or when
// operating the page. Ctrl or Meta is enough; Alt is enough only with a key that types nothing (arrows, Enter, Tab),
// because on the Mac Option with a letter types a character, and so does AltGr on Windows. Function keys neither type
// nor operate anything.
export function needsModifier(press: KeyPress): boolean {
  if (FUNCTION_KEY.test(press.key) || press.metaKey) {
    return false;
  }
  const writes = [...press.key].length === 1 || WRITES_UNSEEN.includes(press.key);
  // Checked before Ctrl: AltGr reports itself as Ctrl+Alt. With Meta, AltGr types nothing either; some browsers report
  // the Mac's Option key this way too.
  if (press.getModifierState?.("AltGraph") === true) {
    return writes;
  }
  if (press.ctrlKey) {
    return false;
  }
  return !press.altKey || writes;
}

// Whether a key press may be a step of a sequence ("g then t"): whatever may be a shortcut of its own, and also a key that
// types a character, because a sequence that starts with one works only outside text fields, where it types nothing.
// A key that types nothing without Ctrl, Alt or Meta (Enter, Space, an arrow) operates the page and is no step.
export function isSequenceStep(press: KeyPress): boolean {
  if (!needsModifier(press)) {
    return true;
  }
  return [...press.key].length === 1 ? press.key.trim() !== "" : WRITES_UNSEEN.includes(press.key);
}

export type RecordingProblem = "needsModifier" | "operatesPage";

// What keeps the key presses of a recording from becoming a binding; null: nothing. One press is a combination
// (`needsModifier`); each of two is a step of a sequence (`isSequenceStep`).
export function recordingProblem(presses: readonly KeyPress[]): RecordingProblem | null {
  if (presses.length < 2) {
    return presses.some(needsModifier) ? "needsModifier" : null;
  }
  return presses.every(isSequenceStep) ? null : "operatesPage";
}

// Enter and Space activate a button as long as no modifier key is pressed.
export function activates(press: KeyPress): boolean {
  return !press.ctrlKey && !press.altKey && !press.metaKey && (press.key === "Enter" || press.key === " ");
}
