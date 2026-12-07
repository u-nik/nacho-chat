import { decodeMentions, encodeMentions, type MentionPick, usedPicks } from "./mentions.ts";
import { storedText } from "./text.ts";

// Editing a message in place: which message, and what is in its field. It belongs to the history, not to the row,
// because the history removes rows as soon as they scroll out of the visible range.
export interface MessageEdit {
  messageId: string;
  text: string;
  // Which people and channels the text names: the field holds names, the IDs behind them are stored.
  picks: MentionPick[];
}

interface Editable {
  id: string;
  body: string;
  mentions: readonly { id: string; name: string }[];
}

// An edit starts with the message's text as the person typed it: with names instead of IDs. `channelName` gives a
// channel's name if it is known.
export function startedEdit(message: Editable, channelName: (id: string) => string | null): MessageEdit {
  return { messageId: message.id, ...decodeMentions(message.body, message.mentions, channelName) };
}

// Input applies only to the edit that is open. Whoever the text named stays remembered until it is saved: whoever cuts
// a name and pastes it elsewhere still mentions that person.
export function typedEdit(edit: MessageEdit | null, messageId: string, text: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? { ...edit, text } : edit;
}

// The response to saving closes only the edit of the message it belongs to: whoever is editing another one by then
// keeps their field.
export function closedEdit(edit: MessageEdit | null, messageId: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? null : edit;
}

// The text as the server would store it. `broadcast`: the person may use `@channel` and `@here` here.
export function editedBody(edit: MessageEdit, broadcast: boolean): string {
  return encodeMentions(storedText(edit.text), usedPicks(edit.text, edit.picks), broadcast);
}
