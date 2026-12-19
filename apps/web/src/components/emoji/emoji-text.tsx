import { splitEmojiNames } from "@/lib/custom-emoji";
import type { CustomEmojiRef } from "@/types";
import { CustomEmojiImage } from "./custom-emoji-image";

interface EmojiTextProps {
  // A summary of a message's text, with its emoji of the Space as `:name:` (decodeMentions).
  text: string;
  // The emoji of the Space the message shows (Message.customEmoji).
  customEmoji: readonly CustomEmojiRef[] | undefined;
}

// A summary of a message, such as in the list of threads or of pins, with the emoji of the Space as pictures (3.28).
export function EmojiText({ text, customEmoji }: EmojiTextProps) {
  return splitEmojiNames(text, customEmoji ?? []).map((part, index) => {
    // The pieces of a text are fixed: their position names them.
    const key = `${index}`;
    return part.kind === "text" ? (
      <span key={key}>{part.text}</span>
    ) : (
      <CustomEmojiImage key={key} emoji={part.emoji} />
    );
  });
}
