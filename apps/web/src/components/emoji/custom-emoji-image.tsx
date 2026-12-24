import { useState } from "react";
import { cn } from "@/lib/utils";
import type { CustomEmojiRef } from "@/types";

const SIZES = {
  // In a line of text: a little larger than the letters, as a Unicode emoji appears there.
  inline: "size-5 align-text-bottom",
  reaction: "size-4",
  picker: "size-6",
  large: "size-8",
  // In a message of nothing but a few emoji, next to Unicode emoji in `text-emoji`.
  message: "size-10 align-text-bottom",
} as const;

interface CustomEmojiImageProps {
  emoji: Pick<CustomEmojiRef, "id" | "name" | "imageUrl">;
  size?: keyof typeof SIZES;
  // Whether the picture stands for itself (its name as the alternative text) or something next to it names it.
  decorative?: boolean;
  className?: string;
}

// An emoji of the Space (specification 3.28): its picture from the address the API gives, with `:name:` as the text for
// a screen reader and on hover. If the picture does not load, the name stands there instead.
export function CustomEmojiImage({ emoji, size = "inline", decorative = false, className }: CustomEmojiImageProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const label = `:${emoji.name}:`;
  if (failed === emoji.imageUrl) {
    return (
      <span
        aria-hidden={decorative || undefined}
        // The name is text, not an emoji: it keeps the size of text.
        className={size === "message" ? "text-body" : undefined}
        data-testid="custom-emoji"
        data-emoji-id={emoji.id}
        data-failed=""
      >
        {label}
      </span>
    );
  }
  return (
    <img
      src={emoji.imageUrl}
      alt={decorative ? "" : label}
      title={label}
      draggable={false}
      onError={() => setFailed(emoji.imageUrl)}
      className={cn("inline-block shrink-0 object-contain", SIZES[size], className)}
      data-testid="custom-emoji"
      data-emoji-id={emoji.id}
    />
  );
}
