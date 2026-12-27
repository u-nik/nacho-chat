import { useContext, useState } from "react";
import { cn } from "@/lib/utils";
import type { CustomEmojiRef } from "@/types";
import { PlaysAnimatedEmojiContext } from "./animated-emoji-setting";

const SIZES = {
  // In a line of text: a little larger than the letters, as a Unicode emoji appears there.
  inline: "size-5 align-text-bottom",
  reaction: "size-4",
  picker: "size-6",
  large: "size-8",
  preview: "size-12",
  // In a message of nothing but a few emoji, next to Unicode emoji in `text-emoji`.
  message: "size-10 align-text-bottom",
} as const;

interface CustomEmojiImageProps {
  emoji: Pick<CustomEmojiRef, "id" | "name" | "imageUrl" | "animationUrl">;
  size?: keyof typeof SIZES;
  // Whether the picture stands for itself (its name as the alternative text) or something next to it names it.
  decorative?: boolean;
  // Whether an animated emoji moves in this place: in a list to choose from only the entry pointed at, next to a name
  // never.
  moving?: boolean;
  className?: string;
}

// An emoji of the Space (specification 3.28): its picture from the address the API gives, with `:name:` as the text for
// a screen reader and on hover. Only here is it decided which of the two pictures of an animated emoji shows: it moves
// where `moving` allows it, unless the person switched that off or the system asks for reduced motion. If the animation
// does not load, the still picture shows; if that does not load either, the name.
export function CustomEmojiImage({
  emoji,
  size = "inline",
  decorative = false,
  moving = true,
  className,
}: CustomEmojiImageProps) {
  const plays = useContext(PlaysAnimatedEmojiContext);
  const [failed, setFailed] = useState<string | null>(null);
  const [failedAnimation, setFailedAnimation] = useState<string | null>(null);
  const label = `:${emoji.name}:`;
  // A pod of the previous release names no animation.
  const animationUrl = emoji.animationUrl ?? null;
  const animated = animationUrl !== null && animationUrl !== failedAnimation;
  const moves = animated && plays && moving;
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
  const image = (
    <img
      src={moves ? animationUrl : emoji.imageUrl}
      alt={decorative ? "" : label}
      title={label}
      draggable={false}
      onError={() => (moves ? setFailedAnimation(animationUrl) : setFailed(emoji.imageUrl))}
      className={cn("inline-block shrink-0 object-contain", SIZES[size], className)}
      data-testid="custom-emoji"
      data-emoji-id={emoji.id}
    />
  );
  // The image stays the same element while it changes between moving and still: the browser shows the one until it has
  // the other.
  return animated ? (
    <picture className="contents">
      {moves && <source media="(prefers-reduced-motion: reduce)" srcSet={emoji.imageUrl} />}
      {image}
    </picture>
  ) : (
    image
  );
}
