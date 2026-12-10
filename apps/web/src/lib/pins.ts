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

// The pin taken off; the same object if the event has already done so.
export function withoutPin(message: Message): Message {
  return pinOf(message) === null ? message : { ...message, pinned: null };
}

// After unpinning, the pin comes off only if nothing newer arrived since the request: anybody may pin it again.
export function unpinnedSince(message: Message, revision: number | undefined): Message {
  return message.revision === revision ? withoutPin(message) : message;
}

// Null for whoever is not a member, and where an older server names no number.
export function pinCountOf(conversation: { membership: { pinCount?: number } | null }): number | null {
  return conversation.membership?.pinCount ?? null;
}

// A changed message in the list of pins; what is no longer pinned leaves it, new pins come by loading again.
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
        const next = newerMessage(entry, message);
        return next.deletedAt !== null || pinOf(next) === null ? [] : [next];
      }),
    })),
  };
}
