import { type EmojiNamed, type EmojiPicture, encodeCustomEmoji, usedCustomEmoji } from "./custom-emoji.ts";
import type { CodeOf } from "./markdown-syntax.ts";
import {
  decodedMentions,
  decodeMentions,
  encodeMentions,
  type FieldMentions,
  insertMention,
  type MentionPick,
  type MentionRange,
  NO_MENTIONS,
  replacedMentions,
  splitMentions,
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
  // The emoji of the Space the text showed as `:name:` when the edit started, with their pictures: saving turns these
  // names back into the same emoji, also if one is removed meanwhile and another takes its name.
  emoji: readonly EmojiPicture[];
}

interface Editable {
  id: string;
  body: string;
  mentions: readonly { id: string; name: string }[];
  // A message of a server from before groups carries none.
  groupMentions?: readonly { id: string; handle: string }[];
  // The emoji of the Space the message shows, a removed one included (Message.customEmoji); a scheduled message names
  // none, and a server from before them neither.
  customEmoji?: readonly EmojiPicture[] | undefined;
}

// What names a text refers to, and the names it carries itself.
export type Named = Pick<Editable, "body" | "mentions" | "groupMentions">;

// What the client knows beyond a message: the name of a member and the handle of a group by ID, null if unknown.
export interface KnownNames {
  member: (id: string) => string | null;
  group: (id: string) => string | null;
}

// The members a message's text refers to but it does not name itself, each once.
export function unnamedMembers(message: Pick<Editable, "body" | "mentions">): string[] {
  const ids = new Set<string>();
  for (const part of splitMentions(message.body)) {
    if (part.kind === "member" && !message.mentions.some((entry) => entry.id === part.id)) {
      ids.add(part.id);
    }
  }
  return [...ids];
}

// A message with the names its text refers to but it does not carry itself: an event names only the members of the
// conversation and no group (specification 5.8), and the cache holds what the event said. What the client knows from
// elsewhere fills in, so that an edit starts with names, not with IDs.
export function withKnownNames<M extends Named>(message: M, known: KnownNames): M {
  const mentions = [...message.mentions];
  const groupMentions = [...(message.groupMentions ?? [])];
  for (const part of splitMentions(message.body)) {
    if (part.kind === "member" && !mentions.some((entry) => entry.id === part.id)) {
      const name = known.member(part.id);
      if (name !== null) {
        mentions.push({ id: part.id, name });
      }
    } else if (part.kind === "group" && !groupMentions.some((entry) => entry.id === part.id)) {
      const handle = known.group(part.id);
      if (handle !== null) {
        groupMentions.push({ id: part.id, handle });
      }
    }
  }
  return mentions.length === message.mentions.length && groupMentions.length === (message.groupMentions?.length ?? 0)
    ? message
    : { ...message, mentions, groupMentions };
}

// Whether its text refers to somebody or to a group it does not name itself.
export function lacksNames(message: Named): boolean {
  return withKnownNames(message, { member: () => "", group: () => "" }) !== message;
}

// An edit starts with the message's text as the person typed it: with names instead of IDs, each with its own ID, even
// where two people have the same name, and a group with its handle. `channelName` gives a channel's name if it is
// known. An emoji becomes `:name:` where the message names it (a removed one included) or the Space has it now
// (`emoji`); the edit remembers which emoji each name stood for, so that saving turns it back into the same one. An
// emoji whose name another one in the text or of the Space has keeps its token: the name would not tell them apart, and
// a name typed or picked during the edit means the emoji the Space has now. `codeOf` says where code is.
export function startedEdit(
  message: Editable,
  channelName: (id: string) => string | null,
  codeOf: CodeOf,
  emoji: readonly EmojiPicture[] = [],
): MessageEdit {
  const named = message.customEmoji ?? [];
  const known = [...named, ...emoji.filter((entry) => !named.some((own) => own.id === entry.id))];
  const used = usedCustomEmoji(message.body, known);
  const namesake = (entry: EmojiNamed) =>
    [...used, ...emoji].some((other) => other.name === entry.name && other.id !== entry.id);
  const shown = used.filter((entry) => !namesake(entry));
  const decoded = decodeMentions(message.body, message.mentions, channelName, codeOf, message.groupMentions, shown);
  return { messageId: message.id, text: decoded.text, mentions: decodedMentions(decoded), emoji: shown };
}

// The names of an edit field after its text changed from `before` to `text`; `caret` is where the caret is after it. The
// names keep their IDs while the text around them changes. The rich-text field reports where its names are (`ranges`):
// it knows whom each means.
export function editedMentions(
  mentions: FieldMentions,
  before: string,
  text: string,
  caret: number | null,
  ranges?: readonly MentionRange[],
): FieldMentions {
  if (ranges === undefined) {
    return trackMentions(mentions, before, text, caret);
  }
  return text === "" ? NO_MENTIONS : replacedMentions(mentions, ranges);
}

// Input applies only to the edit that is open.
export function typedEdit(
  edit: MessageEdit | null,
  messageId: string,
  text: string,
  caret: number | null,
  ranges?: readonly MentionRange[],
): MessageEdit | null {
  return edit !== null && edit.messageId === messageId
    ? { ...edit, text, mentions: editedMentions(edit.mentions, edit.text, text, caret, ranges) }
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

// The emoji the names in an edit stand for: those it started with, then the ones the Space has now (`emoji`).
export function editEmoji<T extends EmojiNamed>(own: readonly T[], emoji: readonly T[] = []): T[] {
  return [...own, ...emoji.filter((entry) => !own.some((known) => known.name === entry.name))];
}

// The text as the server would store it. `broadcast`: the person may use `@channel` and `@here` here; `emoji` are the
// emoji the Space has now, and `codeOf` says where code is.
export function editedBody(
  edit: MessageEdit,
  broadcast: boolean,
  codeOf: CodeOf,
  emoji: readonly EmojiPicture[] = [],
): string {
  const encoded = encodeMentions(edit.text, edit.mentions.ranges, broadcast, codeOf);
  return storedText(encodeCustomEmoji(encoded, editEmoji(edit.emoji, emoji), codeOf));
}
