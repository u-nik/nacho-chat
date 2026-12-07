import { cva, type VariantProps } from "class-variance-authority";
import { Hash } from "lucide-react";
import { useState } from "react";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const spaceIconVariants = cva(
  "flex shrink-0 items-center justify-center overflow-hidden rounded-control border border-border bg-surface text-foreground select-none [&_svg]:size-4",
  {
    variants: {
      size: {
        sm: "size-8",
        md: "size-10",
        lg: "size-12",
      },
    },
    defaultVariants: { size: "md" },
  },
);

interface SpaceIconProps extends VariantProps<typeof spaceIconVariants> {
  name: string;
  // An emoji or empty; then the initials of the name appear. If the font draws it as several glyphs, it still takes the
  // space of one.
  icon: string;
  // The address of the picture (`iconUrl`); it takes precedence over the emoji. If it does not load, whatever would
  // apply without it applies.
  src?: string | null;
  className?: string;
}

export function SpaceIcon({ name, icon, src, size, className }: SpaceIconProps) {
  // Which address failed to load: a new one gets its own attempt.
  const [failed, setFailed] = useState<string | null>(null);
  const letters = initials(name);
  const picture = src !== undefined && src !== null && src !== failed ? src : null;
  return (
    <span
      aria-hidden="true"
      data-testid="space-icon"
      data-picture={picture === null ? undefined : ""}
      className={cn(spaceIconVariants({ size }), className)}
    >
      {picture !== null ? (
        <img
          src={picture}
          alt=""
          decoding="async"
          draggable={false}
          className="size-full object-cover"
          onError={() => setFailed(picture)}
        />
      ) : icon !== "" ? (
        <span className="text-title whitespace-nowrap">{icon}</span>
      ) : letters !== "" ? (
        <span className="text-label">{letters}</span>
      ) : (
        <Hash />
      )}
    </span>
  );
}
