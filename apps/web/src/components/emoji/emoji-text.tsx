import { emojiSummary } from "@/lib/custom-emoji";
import { knownCodeReader } from "@/lib/markdown-syntax";
import type { CustomEmojiRef } from "@/types";
import { CustomEmojiImage } from "./custom-emoji-image";

interface EmojiTextProps {
  // A message's text as a list summarizes it, with its emoji of the Space as tokens.
  text: string;
  // The emoji of the Space the message shows (Message.customEmoji).
  customEmoji: readonly CustomEmojiRef[] | undefined;
  // How many characters the summary keeps; an emoji counts as one.
  limit: number;
  // Whether the Space has formulas: what stands in one is no emoji.
  formulas: boolean;
}

// The summary of a message in one line, such as in the list of threads or of pins, with the emoji of the Space as
// pictures (3.28). Of a long text that nobody has read yet, only the beginning is read for code (knownCodeReader).
export function EmojiText({ text, customEmoji, limit, formulas }: EmojiTextProps) {
  return emojiSummary(text, customEmoji ?? [], limit, knownCodeReader(formulas)).map((part, index) => {
    // The pieces of a text are fixed: their position names them.
    const key = `${index}`;
    return part.kind === "text" ? (
      <span key={key}>{part.text}</span>
    ) : (
      <CustomEmojiImage key={key} emoji={part.emoji} />
    );
  });
}
