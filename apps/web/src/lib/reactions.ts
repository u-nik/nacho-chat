import type { components } from "./api/schema";

type Schemas = components["schemas"];
type Message = Schemas["Message"];

// Ein Event nennt, wer welches Emoji gesetzt oder entfernt hat. War es die Person selbst (in einem anderen Tab), steht damit fest, ob sie so reagiert hat.
export function withOwnChange(
  message: Message,
  change: Schemas["ReactionChange"] | undefined,
  ownMemberId: string | null,
): Message {
  if (change === undefined || change.memberId !== ownMemberId) {
    return message;
  }
  return {
    ...message,
    reactions: message.reactions.map((reaction) =>
      reaction.emoji === change.emoji ? { ...reaction, reacted: change.added } : reaction,
    ),
  };
}

// Die eigene Reaction ist entfernt; die Antwort darauf trägt nichts. Hat das Event dazu die Nachricht schon ersetzt, ändert sich nichts mehr.
export function withoutOwnReaction(message: Message, emoji: string): Message {
  const own = message.reactions.find((reaction) => reaction.emoji === emoji && reaction.reacted === true);
  if (own === undefined) {
    return message;
  }
  return {
    ...message,
    reactions: message.reactions.flatMap((reaction) => {
      if (reaction !== own) {
        return [reaction];
      }
      return reaction.count > 1 ? [{ ...reaction, count: reaction.count - 1, reacted: false }] : [];
    }),
  };
}

export function hasReacted(message: Pick<Message, "reactions">, emoji: string): boolean {
  return message.reactions.some((reaction) => reaction.emoji === emoji && reaction.reacted === true);
}
