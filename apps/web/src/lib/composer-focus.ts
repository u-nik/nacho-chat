// Wer per Tastatur zu einer Konversation wechselt (Tastenkürzel, Schnellwechsler), schreibt dort weiter: Ihr Eingabefeld nimmt den Fokus, sobald es steht und ihn bekommen kann. Die Bitte verfällt, wenn das nicht bald geschieht, etwa in einem archivierten Channel.
const FOCUS_REQUEST_MS = 5000;

// `conversationId` null: die Konversation, die als Nächste erscheint, nur nicht `except`, die gerade noch steht.
let wanted: { conversationId: string | null; except: string | null; at: number } | null = null;
// Das Eingabefeld der gezeigten Konversation, solange es steht. `focus` sagt, ob es den Fokus bekam.
let shown: { conversationId: string; focus: () => boolean } | null = null;

// Bittet für das Eingabefeld dieser Konversation. Ohne Kennung gilt die Bitte der Konversation, in der ein anderer Space gleich öffnet: Welche das ist, entscheidet erst dessen Route.
export function requestComposerFocus(conversationId: string | null, now = Date.now()): void {
  wanted = { conversationId, except: conversationId === null ? (shown?.conversationId ?? null) : null, at: now };
}

function meant(conversationId: string): boolean {
  return (
    wanted !== null && (wanted.conversationId ?? conversationId) === conversationId && wanted.except !== conversationId
  );
}

// Erfüllt die Bitte, wenn das Eingabefeld ihrer Konversation steht. Hält ein Dialog den Fokus fest, gelingt das nicht: Die Bitte bleibt, bis er schließt und es erneut versucht. true: Das Feld hat den Fokus.
export function grantComposerFocus(now = Date.now()): boolean {
  if (wanted === null) {
    return false;
  }
  if (now - wanted.at >= FOCUS_REQUEST_MS) {
    wanted = null;
    return false;
  }
  if (shown === null || !meant(shown.conversationId) || !shown.focus()) {
    return false;
  }
  wanted = null;
  return true;
}

// Meldet das Eingabefeld einer Konversation an und erfüllt eine Bitte, die schon auf es wartet. Die Rückgabe meldet es ab.
export function registerComposer(conversationId: string, focus: () => boolean, now = Date.now()): () => void {
  const entry = { conversationId, focus };
  shown = entry;
  grantComposerFocus(now);
  return () => {
    if (shown === entry) {
      shown = null;
    }
  };
}
