import type { Message, MessageVersion } from "@/types";

// Whether a message has a history its reader may open: their own, once it was edited. Whoever else reads it learns only
// that it was edited (specification 3.7).
export function hasVersions(message: Message, ownMemberId: string): boolean {
  return message.author.id === ownMemberId && message.editedAt !== null && message.deletedAt === null;
}

// Whether bringing a text back would change the message and leave something of it: a message without files that forwards
// nothing needs a text.
export function isRestorable(message: Message, version: MessageVersion): boolean {
  if (version.current || version.body === message.body) {
    return false;
  }
  return version.body !== "" || message.attachments.length > 0 || message.forwarded != null;
}
