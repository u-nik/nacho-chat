// Das Suchfeld der offenen Ansicht „Suche“, solange es steht. Wer dort das Tastenkürzel zur Suche drückt, landet in ihm, statt die Suche leer neu zu öffnen.
let shown: { focus: () => void } | null = null;

// Meldet das Suchfeld an; die Rückgabe meldet es ab.
export function registerSearchField(focus: () => void): () => void {
  const entry = { focus };
  shown = entry;
  return () => {
    if (shown === entry) {
      shown = null;
    }
  };
}

// Gibt dem Suchfeld den Fokus, wenn es steht. false: Die Suche ist nicht offen.
export function focusSearchField(): boolean {
  if (shown === null) {
    return false;
  }
  shown.focus();
  return true;
}
