import { isLater } from "./activity.ts";
import type { components } from "./api/schema";
import { beganWithScreen } from "./calls.ts";
import { isChannel, otherParticipants, reportedCount } from "./conversations.ts";
import { type EmojiTextPart, summaryOf } from "./custom-emoji.ts";
import { type Said, said } from "./forwarding.ts";
import { memberLabel } from "./members.ts";
import { newerMessage } from "./messages.ts";
import { plainLine, type TextNames } from "./plain-text.ts";

type Schemas = components["schemas"];
type Conversation = Schemas["Conversation"];
type CustomEmojiRef = Schemas["CustomEmojiRef"];
type DirectConversationList = Schemas["DirectConversationList"];
type Message = Schemas["Message"];

// The view with all direct messages of a Space (docs/specification.md 3.6), as the address of a conversation names it:
// all of them, or only those that report something ("Unread only").
export const DIRECTS_VIEWS = ["all", "unread"] as const;
export type DirectsView = (typeof DIRECTS_VIEWS)[number];

// What of an address stays when the person goes on beside the open list: to another conversation of it, or to a column
// of the one that is open. Every other way to a conversation leaves the list.
export function keptDirects(search: { directs?: DirectsView | undefined }): { directs?: DirectsView } {
  return search.directs === undefined ? {} : { directs: search.directs };
}

export interface DirectEntry {
  conversation: Conversation;
  // null: it holds no message. undefined: the list does not know the conversation yet.
  last: Message | null | undefined;
  // Where it stands in the list: when something was said in it last, or when it was created.
  at: string;
}

// The direct messages among the person's conversations, the one in which something was said last first. At the same
// moment the ID decides, as on the server.
export function directEntries(
  conversations: readonly Conversation[],
  list: DirectConversationList | undefined,
): DirectEntry[] {
  const last = new Map(list?.items.map((entry) => [entry.conversationId, entry.lastMessage]));
  return conversations
    .filter((conversation) => !isChannel(conversation))
    .map((conversation) => {
      const message = last.has(conversation.id)
        ? last.get(conversation.id)
        : conversation.lastSeq === 0
          ? null
          : undefined;
      return { conversation, last: message, at: message?.createdAt ?? conversation.createdAt };
    })
    .sort((left, right) => {
      if (left.at !== right.at) {
        return isLater(left.at, right.at) ? -1 : 1;
      }
      return left.conversation.id > right.conversation.id ? -1 : 1;
    });
}

// Letters that are no other letter with a mark for Unicode, but are typed as one without it on other keyboards.
const PLAIN_LETTERS: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
  ħ: "h",
  ŧ: "t",
  ŋ: "n",
};

// Without accents and capitals: "muller" finds "Müller", however the name spells the letter.
function folded(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[ßæœøłđðþıħŧŋ]/gu, (letter) => PLAIN_LETTERS[letter] ?? letter);
}

// Whether each word of what was typed is in one of the names.
export function matchesNames(names: readonly string[], query: string): boolean {
  const known = names.map(folded);
  return folded(query)
    .split(/\s+/u)
    .every((word) => known.some((name) => name.includes(word)));
}

export interface DirectFilter {
  view: DirectsView;
  // What is typed in the search field.
  query: string;
  // The conversation that is open: it stays in the list, although it is read by then.
  openId: string | null;
  ownMemberId: string;
  // Stands for somebody whose account is deleted.
  deletedAccount: string;
}

// What of the list shows: with "Unread only" what reports something, a muted conversation only for a mention, and what
// the names of the participants match.
export function shownDirects(
  entries: readonly DirectEntry[],
  { view, query, openId, ownMemberId, deletedAccount }: DirectFilter,
): DirectEntry[] {
  return entries.filter(({ conversation }) => {
    if (view === "unread" && conversation.id !== openId && reportedCount(conversation) === 0) {
      return false;
    }
    const names = otherParticipants(conversation, ownMemberId).map((member) => memberLabel(member, deletedAccount));
    return matchesNames(names, query);
  });
}

// The order while the person has the list in hand, by pointer or keyboard: what they see stays where it is, also if it no
// longer matches, and what is new to the list comes at its end. `known`: the conversations there still are.
export function heldOrder(shown: readonly string[], next: readonly string[], known: ReadonlySet<string>): string[] {
  const held = shown.filter((id) => known.has(id));
  return [...held, ...next.filter((id) => !held.includes(id))];
}

// The conversation the view opens with when no direct message is open: the one opened last, otherwise the first of the
// list.
export function startDirect(entries: readonly DirectEntry[], lastOpenedId: string | null): string | null {
  const last = entries.find(({ conversation }) => conversation.id === lastOpenedId);
  return (last ?? entries[0])?.conversation.id ?? null;
}

export interface LineTexts {
  // Before one's own message.
  own: string;
  // Before that of somebody else, in a group.
  by: (values: { name: string }) => string;
  // Before what a message without a comment forwards, and for one that forwards nothing that is left.
  forwarded: string;
  forwardedMessage: string;
  selfDeleting: string;
  call: string;
  // The entry of a call that began with somebody's screen.
  sharedScreen: string;
  deleted: string;
  deletedAccount: string;
}

// How many characters of a message its entry holds; the width of the list shows fewer.
const LINE_LENGTH = 160;

// What an entry says of its last message, as one line: whose it is ("You:", in a group the author) and its text without
// formatting. A message without text names its files, one that forwards says so.
export function lastLine(
  message: Message,
  conversation: Pick<Conversation, "kind">,
  ownMemberId: string,
  names: Omit<TextNames<CustomEmojiRef>, "emoji">,
  texts: LineTexts,
): EmojiTextPart<CustomEmojiRef>[] {
  if (message.deletedAt !== null) {
    return [{ kind: "text", text: texts.deleted }];
  }
  const shown = said(message);
  const text = plainLine(shown.body, { ...names, emoji: shown.customEmoji ?? [] }, LINE_LENGTH);
  const what = text.length > 0 ? text : withoutWords(shown);
  const author = memberLabel(message.author, texts.deletedAccount);
  if (message.kind === "action") {
    // An action (`/me`) goes on from the name.
    return [{ kind: "text", text: `${author} ` }, ...what];
  }
  const before: string[] = [];
  if (message.author.id === ownMemberId) {
    before.push(texts.own);
  } else if (conversation.kind === "group_dm") {
    before.push(texts.by({ name: author }));
  }
  if (what.length === 0) {
    what.push({ kind: "text", text: withoutAnything(message, texts) });
  } else if (message.body === "" && message.forwarded != null) {
    before.push(texts.forwarded);
  }
  return before.length === 0 ? what : [{ kind: "text", text: `${before.join(" ")} ` }, ...what];
}

// What stands for a message that has neither text nor files.
function withoutAnything(message: Message, texts: LineTexts): string {
  if (message.selfDeleting != null) {
    return texts.selfDeleting;
  }
  if (message.kind === "call") {
    return beganWithScreen(message.call) ? texts.sharedScreen : texts.call;
  }
  return texts.forwardedMessage;
}

// What a message without a word says: the names of its files, or nothing but signs of the formatting, such as a single
// "-".
function withoutWords({ body, attachments }: Said): EmojiTextPart<CustomEmojiRef>[] {
  const said = attachments.length > 0 ? attachments.map((file) => file.name).join(", ") : body;
  return summaryOf([{ kind: "text", text: said }], LINE_LENGTH);
}

export interface DirectChange {
  list: DirectConversationList;
  // The last message is gone: which one is the last now, only the server says.
  reload: boolean;
}

// The list after a message of the history of one of its conversations, with its place there as `seq`, is new, edited or
// deleted. `direct`: the conversation is a direct message of the person; one the list lacks is added then.
export function withLastMessage(list: DirectConversationList, message: Message, direct: boolean): DirectChange {
  const known = list.items.find((entry) => entry.conversationId === message.conversationId);
  const last = known?.lastMessage ?? null;
  const newer = message.deletedAt === null && message.seq > (last?.seq ?? 0);
  const taken = last?.id === message.id ? newerMessage(last, message) : newer ? message : last;
  if (taken === last || (known === undefined && !direct)) {
    return { list, reload: false };
  }
  const entry = { conversationId: message.conversationId, lastMessage: taken };
  return {
    list: {
      ...list,
      items:
        known === undefined ? [...list.items, entry] : list.items.map((other) => (other === known ? entry : other)),
    },
    reload: taken !== null && taken.deletedAt !== null,
  };
}
