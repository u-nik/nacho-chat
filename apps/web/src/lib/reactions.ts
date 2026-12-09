import type { components } from "./api/schema";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type Reaction = Schemas["Reaction"];

// What two spellings of an emoji share: the emoji without variation selectors. The server compares reactions the same
// way (`EmojiKey` in apps/server/internal/validate); a skin tone stays part of it.
export function emojiKey(emoji: string): string {
  return emoji.replace(/[\uFE0E\uFE0F]/gu, "");
}

// The entry under which a message carries an emoji. The exact spelling comes first: a pod of the previous release
// still lists two spellings side by side.
function carried(message: Pick<Message, "reactions">, emoji: string): Reaction | undefined {
  const key = emojiKey(emoji);
  return (
    message.reactions.find((reaction) => reaction.emoji === emoji) ??
    message.reactions.find((reaction) => emojiKey(reaction.emoji) === key)
  );
}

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
  const changed = carried(message, change.emoji);
  return {
    ...message,
    reactions: message.reactions.map((reaction) =>
      reaction === changed ? { ...reaction, reacted: change.added } : reaction,
    ),
  };
}

// The person's own reaction is removed; the response to that carries nothing. If the event for it has already replaced
// the message, nothing changes any more.
export function withoutOwnReaction(message: Message, emoji: string): Message {
  const own = carried(message, emoji);
  if (own === undefined || own.reacted !== true) {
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

// What picking an emoji on a message means. The message carries an emoji under the spelling that arrived first, and a
// pick names that one: a server of the previous release still tells the spellings apart.
export function reactionWith(message: Pick<Message, "reactions">, emoji: string): { emoji: string; reacted: boolean } {
  const shown = carried(message, emoji);
  return { emoji: shown?.emoji ?? emoji, reacted: shown?.reacted === true };
}
