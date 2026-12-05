interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

// Ob eine Taste ohne Strg, Alt oder Meta gedrückt wurde. Als Tastenkürzel taugt sie dann nicht: Sie fehlte beim Schreiben (ein Buchstabe, auch mit Umschalt) oder beim Bedienen (Enter, Leertaste, Pfeile). Funktionstasten schreiben und bedienen nichts.
export function needsModifier(press: KeyPress): boolean {
  return !press.ctrlKey && !press.altKey && !press.metaKey && !/^F\d{1,2}$/u.test(press.key);
}

// Enter und Leertaste lösen eine Schaltfläche aus.
export function activates(press: KeyPress): boolean {
  return needsModifier(press) && (press.key === "Enter" || press.key === " ");
}
