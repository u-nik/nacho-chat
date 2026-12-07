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

// Enter and Space activate a button as long as no modifier key is pressed.
export function activates(press: KeyPress): boolean {
  return !press.ctrlKey && !press.altKey && !press.metaKey && (press.key === "Enter" || press.key === " ");
}
