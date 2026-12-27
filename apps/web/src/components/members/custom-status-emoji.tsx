import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { DEFAULT_EMOJI } from "@/constants/custom-status";
import { customEmojiIdOf } from "@/lib/custom-emoji";
import { cn } from "@/lib/utils";
import type { CustomEmojiRef } from "@/types";

interface CustomStatusEmojiProps {
  // An emoji of Unicode, or the token of one of the Space with the emoji it stands for.
  emoji: string;
  customEmoji?: CustomEmojiRef | undefined;
  className?: string;
}

// The emoji of a status, 16 px next to a name, where it never moves (3.28). Whoever shows it says what it means.
export function CustomStatusEmoji({ emoji, customEmoji, className }: CustomStatusEmojiProps) {
  return customEmoji === undefined ? (
    <span aria-hidden="true" className={cn("shrink-0", className)}>
      {emoji === "" || customEmojiIdOf(emoji) !== null ? DEFAULT_EMOJI : emoji}
    </span>
  ) : (
    // Its own tooltip would lie over that of the status.
    <CustomEmojiImage
      emoji={customEmoji}
      size="reaction"
      decorative
      moving={false}
      className={cn("pointer-events-none", className)}
    />
  );
}
