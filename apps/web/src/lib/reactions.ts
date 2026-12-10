import type { components } from "./api/schema";

type Schemas = components["schemas"];
type Message = Schemas["Message"];
type Reaction = Schemas["Reaction"];

// What two spellings of an emoji share: the emoji without variation selectors. The server compares reactions the same
// way (`EmojiKey` in apps/server/internal/validate); a skin tone stays part of it.
export function emojiKey(emoji: string): string {
  return emoji.replace(/[\uFE0E\uFE0F]/gu, "");
}

// The entry under which a message carries an emoji, as the server named it: in an event and in what the client sent,
// that is always the spelling the message shows. A pod of the previous release lists two spellings side by side, and a
// change to one of them says nothing about the other.
function carried(message: Pick<Message, "reactions">, emoji: string): Reaction | undefined {
  return message.reactions.find((reaction) => reaction.emoji === emoji);
}

// An event names who added or removed which emoji. If it was the person themselves (in another tab), this settles
// whether they reacted that way. `before` is the message as the client held it until now. If the removed spelling is no
// longer listed, another spelling of the same emoji that is listed alone would otherwise take over the removed
// spelling's mark when the message is merged (`newerMessage`): it keeps its own instead.
export function withOwnChange(
  message: Message,
  change: Schemas["ReactionChange"] | undefined,
  ownMemberId: string | null,
  before: Pick<Message, "reactions"> | null = null,
): Message {
  if (change === undefined || change.memberId !== ownMemberId) {
    return message;
  }
  const changed = carried(message, change.emoji);
  const key = emojiKey(change.emoji);
  const gone = !change.added && changed === undefined;
  return {
    ...message,
    reactions: message.reactions.map((reaction) => {
      if (reaction === changed) {
        return { ...reaction, reacted: change.added };
      }
      if (gone && reaction.reacted === undefined && emojiKey(reaction.emoji) === key) {
        return {
          ...reaction,
          reacted: (before === null ? undefined : carried(before, reaction.emoji))?.reacted ?? false,
        };
      }
      return reaction;
    }),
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
// pick names that one, even where the picker offers the other: a server of the previous release still tells the
// spellings apart.
export function reactionWith(message: Pick<Message, "reactions">, emoji: string): { emoji: string; reacted: boolean } {
  const key = emojiKey(emoji);
  const shown = carried(message, emoji) ?? message.reactions.find((reaction) => emojiKey(reaction.emoji) === key);
  return { emoji: shown?.emoji ?? emoji, reacted: shown?.reacted === true };
}
