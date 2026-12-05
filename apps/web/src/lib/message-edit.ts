import { decodeMentions, encodeMentions, type MentionPick, usedPicks } from "./mentions.ts";
import { storedText } from "./text.ts";

// Die Bearbeitung einer Nachricht an Ort und Stelle: welche Nachricht, und was in ihrem Feld steht. Sie gehört dem Verlauf und nicht der Zeile, denn der Verlauf baut Zeilen ab, sobald sie aus dem sichtbaren Ausschnitt rollen.
export interface MessageEdit {
  messageId: string;
  text: string;
  // Wen und welche Channels der Text nennt: Im Feld stehen Namen, gespeichert werden die Kennungen dahinter.
  picks: MentionPick[];
}

interface Editable {
  id: string;
  body: string;
  mentions: readonly { id: string; name: string }[];
}

// Eine Bearbeitung beginnt mit dem Text der Nachricht, wie die Person ihn getippt hat: mit Namen statt Kennungen. `channelName` nennt den Namen eines Channels, soweit er bekannt ist.
export function startedEdit(message: Editable, channelName: (id: string) => string | null): MessageEdit {
  return { messageId: message.id, ...decodeMentions(message.body, message.mentions, channelName) };
}

// Eine Eingabe gilt nur der Bearbeitung, die offen ist. Wen der Text nannte, bleibt gemerkt, bis gespeichert wird: Wer einen Namen ausschneidet und woanders einfügt, erwähnt weiter.
export function typedEdit(edit: MessageEdit | null, messageId: string, text: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? { ...edit, text } : edit;
}

// Die Antwort auf das Speichern schließt nur die Bearbeitung der Nachricht, der sie gilt: Wer inzwischen eine andere bearbeitet, behält sein Feld.
export function closedEdit(edit: MessageEdit | null, messageId: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? null : edit;
}

// Der Text, wie der Server ihn speichern würde. `broadcast`: Die Person darf hier `@channel` und `@here` verwenden.
export function editedBody(edit: MessageEdit, broadcast: boolean): string {
  return encodeMentions(storedText(edit.text), usedPicks(edit.text, edit.picks), broadcast);
}
