import type { components } from "./api/schema";

type Schemas = components["schemas"];
type Message = Schemas["Message"];

// An event names who added or removed which emoji. If it was the person themselves (in another tab), this settles
// whether they reacted that way.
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

// The person's own reaction is removed; the response to that carries nothing. If the event for it has already replaced
// the message, nothing changes any more.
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
