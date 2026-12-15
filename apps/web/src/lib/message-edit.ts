import {
  decodedMentions,
  decodeMentions,
  encodeMentions,
  type FieldMentions,
  insertMention,
  type MentionPick,
  type Trigger,
  trackMentions,
} from "./mentions.ts";
import { storedText } from "./text.ts";

// Editing a message in place: which message, and what is in its field. It belongs to the history, not to the row,
// because the history removes rows as soon as they scroll out of the visible range.
export interface MessageEdit {
  messageId: string;
  text: string;
  // Where the field names people and channels: the field holds names, the IDs behind them are stored.
  mentions: FieldMentions;
}

interface Editable {
  id: string;
  body: string;
  mentions: readonly { id: string; name: string }[];
  // A message of a server from before groups carries none.
  groupMentions?: readonly { id: string; handle: string }[];
}

// An edit starts with the message's text as the person typed it: with names instead of IDs, each with its own ID, even
// where two people have the same name, and a group with its handle. `channelName` gives a channel's name if it is
// known.
export function startedEdit(message: Editable, channelName: (id: string) => string | null): MessageEdit {
  const decoded = decodeMentions(message.body, message.mentions, channelName, undefined, message.groupMentions);
  return { messageId: message.id, text: decoded.text, mentions: decodedMentions(decoded) };
}

// Input applies only to the edit that is open; `caret` is where the caret is after it. The names keep their IDs while
// the text around them changes.
export function typedEdit(
  edit: MessageEdit | null,
  messageId: string,
  text: string,
  caret: number | null,
): MessageEdit | null {
  return edit !== null && edit.messageId === messageId
    ? { ...edit, text, mentions: trackMentions(edit.mentions, edit.text, text, caret) }
    : edit;
}

// What was picked from a suggestion list replaces what was typed.
export function pickedEdit(
  edit: MessageEdit | null,
  messageId: string,
  range: Pick<Trigger, "start" | "end">,
  inserted: string,
  pick: MentionPick | null,
): MessageEdit | null {
  if (edit === null || edit.messageId !== messageId) {
    return edit;
  }
  const insertion = insertMention(edit.mentions, edit.text, range, inserted, pick);
  return { ...edit, text: insertion.text, mentions: insertion.mentions };
}

// The response to saving closes only the edit of the message it belongs to: whoever is editing another one by then
// keeps their field.
export function closedEdit(edit: MessageEdit | null, messageId: string): MessageEdit | null {
  return edit !== null && edit.messageId === messageId ? null : edit;
}

// The text as the server would store it. `broadcast`: the person may use `@channel` and `@here` here.
export function editedBody(edit: MessageEdit, broadcast: boolean): string {
  return storedText(encodeMentions(edit.text, edit.mentions.ranges, broadcast));
}
