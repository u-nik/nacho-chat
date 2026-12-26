import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { customEmojiIdOf } from "@/lib/custom-emoji";
import type { CustomEmojiRef } from "@/types";

interface ReactionEmojiProps {
  // The emoji of the reaction: a Unicode emoji or the token of an emoji of the Space.
  emoji: string;
  // The emoji of the Space the message names (Message.customEmoji).
  customEmoji: readonly CustomEmojiRef[] | undefined;
  size?: "reaction" | "picker";
  // Nothing next to it says which emoji it is: an emoji of the Space then does so for a screen reader.
  named?: boolean;
}

// The emoji of a reaction as it appears: a Unicode emoji as text, an emoji of the Space as its picture (3.28). A token the
// message names no emoji for stays text, like in the text of a message.
export function ReactionEmoji({ emoji, customEmoji, size = "reaction", named = false }: ReactionEmojiProps) {
  const id = customEmojiIdOf(emoji);
  const known = id === null ? undefined : customEmoji?.find((entry) => entry.id === id);
  if (known === undefined) {
    return <>{emoji}</>;
  }
  return <CustomEmojiImage emoji={known} size={size} decorative={!named} />;
}
