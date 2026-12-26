import type { InfiniteData } from "@tanstack/react-query";
import type { components } from "./api/schema";
import { newerMessage } from "./messages.ts";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type SavedMessage = Schemas["SavedMessage"];
type SavedMessageList = Schemas["SavedMessageList"];
type SavedMessageMark = Schemas["SavedMessageMark"];
type SavedMessageMarkList = Schemas["SavedMessageMarkList"];

// The entries of the person's saved messages by the ID of the message: the history looks up its rows in them.
export function marksByMessage(list: SavedMessageMarkList): ReadonlyMap<string, SavedMessageMark> {
  return new Map(list.items.map((mark) => [mark.messageId, mark]));
}

// How many of the entries are due: what the sidebar counts.
export function dueCount(list: SavedMessageMarkList): number {
  return list.items.filter((mark) => mark.due).length;
}

// An entry without its message.
export function markOf(saved: SavedMessage): SavedMessageMark {
  return {
    messageId: saved.message.id,
    conversationId: saved.message.conversationId,
    remindAt: saved.remindAt,
    due: saved.due,
    etag: saved.etag,
  };
}

// An entry as the server answered it, among the marks: in its place, or first, since it is the newest.
export function withMark(
  list: SavedMessageMarkList | undefined,
  saved: SavedMessage,
): SavedMessageMarkList | undefined {
  if (list === undefined) {
    return list;
  }
  const mark = markOf(saved);
  return list.items.some((entry) => entry.messageId === mark.messageId)
    ? { ...list, items: list.items.map((entry) => (entry.messageId === mark.messageId ? mark : entry)) }
    : { ...list, items: [mark, ...list.items] };
}

export function withoutMark(
  list: SavedMessageMarkList | undefined,
  messageId: string,
): SavedMessageMarkList | undefined {
  return list === undefined || !list.items.some((entry) => entry.messageId === messageId)
    ? list
    : { ...list, items: list.items.filter((entry) => entry.messageId !== messageId) };
}

// Changes the entry of one message in the pages of the view; null takes it out. Pages without it stay as they are.
function changeEntry(
  list: InfiniteData<SavedMessageList> | undefined,
  messageId: string,
  change: (entry: SavedMessage) => SavedMessage | null,
): InfiniteData<SavedMessageList> | undefined {
  if (list === undefined || !list.pages.some((page) => page.items.some((entry) => entry.message.id === messageId))) {
    return list;
  }
  return {
    ...list,
    pages: list.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((entry) => {
        const next = entry.message.id === messageId ? change(entry) : entry;
        return next === null ? [] : [next];
      }),
    })),
  };
}

// An entry as the server answered it, in the pages that hold it. In those of the entries that are due, one with a new
// time has no place any more. An entry they do not hold comes by loading again.
export function withSaved(
  list: InfiniteData<SavedMessageList> | undefined,
  saved: SavedMessage,
  onlyDue: boolean,
): InfiniteData<SavedMessageList> | undefined {
  return changeEntry(list, saved.message.id, () => (onlyDue && !saved.due ? null : saved));
}

export function withoutSaved(
  list: InfiniteData<SavedMessageList> | undefined,
  messageId: string,
): InfiniteData<SavedMessageList> | undefined {
  return changeEntry(list, messageId, () => null);
}

// A message that changed, in the entry that saves it; with a deleted one its entry goes.
export function withSavedMessage(
  list: InfiniteData<SavedMessageList> | undefined,
  message: Message,
): InfiniteData<SavedMessageList> | undefined {
  return changeEntry(list, message.id, (entry) => {
    const next = newerMessage(entry.message, message);
    return next.deletedAt === null ? { ...entry, message: next } : null;
  });
}
