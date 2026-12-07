import { cva, type VariantProps } from "class-variance-authority";
import { UserRound } from "lucide-react";
import { useState } from "react";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const avatarVariants = cva(
  "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-surface-raised text-foreground select-none [&_svg]:size-4",
  {
    variants: {
      size: {
        xs: "size-6 text-caption",
        sm: "size-8 text-caption",
        md: "size-10 text-label",
        lg: "size-12 text-label",
      },
    },
    defaultVariants: { size: "md" },
  },
);

interface AvatarProps extends VariantProps<typeof avatarVariants> {
  name: string;
  // The address of the picture (`avatarUrl`); without it, and if it does not load, the initials appear.
  src?: string | null;
  className?: string;
}

// A person as a circle: with their picture or, without one, with their initials.
export function Avatar({ name, src, size, className }: AvatarProps) {
  // Which address failed to load: a new one gets its own attempt.
  const [failed, setFailed] = useState<string | null>(null);
  const letters = initials(name);
  const picture = src !== undefined && src !== null && src !== failed ? src : null;
  return (
    <span
      aria-hidden="true"
      data-testid="avatar"
      data-picture={picture === null ? undefined : ""}
      className={cn(avatarVariants({ size }), className)}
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
      ) : letters === "" ? (
        <UserRound />
      ) : (
        letters
      )}
    </span>
  );
}
