import type { InfiniteData } from "@tanstack/react-query";
import type { components } from "./api/schema";
import { newerMessage } from "./messages.ts";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type MessagePin = Schemas["MessagePin"];
type PinList = Schemas["PinList"];

// Who pinned a message and when; null if it is not pinned. A server of the previous release names no pin.
export function pinOf(message: { pinned?: MessagePin | null }): MessagePin | null {
  return message.pinned ?? null;
}

// The pin is taken off the message; the response to that carries nothing. If the event for it has already replaced the
// message, nothing changes any more.
export function withoutPin(message: Message): Message {
  return pinOf(message) === null ? message : { ...message, pinned: null };
}

// How many pins a conversation has; null where a server of the previous release does not say.
export function pinCountOf(conversation: { pinCount?: number }): number | null {
  return conversation.pinCount ?? null;
}

// The newer of two states of a listed message. One from a server of the previous release names no pin and keeps the one
// the list knows.
function newerPinned(entry: Message, message: Message): Message {
  const next = newerMessage(entry, message);
  return next.pinned === undefined ? { ...next, pinned: pinOf(entry) } : next;
}

// A changed message in a conversation's list of pins: edited, reacted to, deleted or unpinned. What is no longer pinned
// leaves the list; what was pinned anew the list learns only by loading again.
export function withPinnedMessage(
  list: InfiniteData<PinList> | undefined,
  message: Message,
): InfiniteData<PinList> | undefined {
  if (list === undefined || !list.pages.some((page) => page.items.some((entry) => entry.id === message.id))) {
    return list;
  }
  return {
    ...list,
    pages: list.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((entry) => {
        if (entry.id !== message.id) {
          return [entry];
        }
        const next = newerPinned(entry, message);
        return next.deletedAt !== null || pinOf(next) === null ? [] : [next];
      }),
    })),
  };
}
