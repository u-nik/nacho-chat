// Die Bearbeitung einer Nachricht an Ort und Stelle: welche Nachricht, und was in ihrem Feld steht. Sie gehört dem Verlauf und nicht der Zeile, denn der Verlauf baut Zeilen ab, sobald sie aus dem sichtbaren Ausschnitt rollen.
export interface MessageEdit {
  messageId: string;
  text: string;
}

export function startedEdit(message: { id: string; body: string }): MessageEdit {
  return { messageId: message.id, text: message.body };
}

// Eine Eingabe gilt nur der Bearbeitung, die offen ist.
export function typedEdit(edit: MessageEdit | null, messageId: string, text: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? { ...edit, text } : edit;
}

// Die Antwort auf das Speichern schließt nur die Bearbeitung der Nachricht, der sie gilt: Wer inzwischen eine andere bearbeitet, behält sein Feld.
export function closedEdit(edit: MessageEdit | null, messageId: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? null : edit;
}
