import { cva, type VariantProps } from "class-variance-authority";
import { UserRound } from "lucide-react";
import { useState } from "react";
import { avatarLetters } from "@/lib/avatar";
import { avatarTone } from "@/lib/avatar-tone";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const avatarVariants = cva(
  "flex shrink-0 items-center justify-center overflow-hidden rounded-full border select-none [&_svg]:size-4",
  {
    variants: {
      // Initials on the person's tone; a picture, or a person nobody knows yet, on the neutral surface.
      toned: {
        true: "avatar-tone border-transparent",
        false: "border-border bg-surface-raised text-foreground",
      },
      size: {
        // Two of them overlap in the sidebar for a group: too small for initials, the tone or picture says enough.
        "2xs": "size-4",
        xs: "size-6 text-caption",
        sm: "size-8 text-caption",
        md: "size-10 text-label",
        lg: "size-12 text-label",
      },
    },
    defaultVariants: { size: "md" },
  },
);

interface AvatarProps extends Omit<VariantProps<typeof avatarVariants>, "toned"> {
  name: string;
  // Whose tone the initials take (avatarTone): the member's ID, at the account menu the account's.
  id: string;
  // The address of the picture (`avatarUrl`); without it, and if it does not load, the initials appear.
  src?: string | null;
  // How many initials it shows instead of what its size holds (avatarLetters).
  letters?: 0 | 1 | 2;
  className?: string;
}

// A person as a circle: with their picture or, without one, with their initials.
export function Avatar({ name, id, src, size, letters: count, className }: AvatarProps) {
  // Which address failed to load: a new one gets its own attempt.
  const [failed, setFailed] = useState<string | null>(null);
  const shown = count ?? avatarLetters(size ?? "md");
  const letters = shown === 0 ? "" : initials(name, shown);
  const picture = src !== undefined && src !== null && src !== failed ? src : null;
  const tone = picture === null ? avatarTone(id) : undefined;
  return (
    <span
      aria-hidden="true"
      data-testid="avatar"
      data-picture={picture === null ? undefined : ""}
      data-tone={tone}
      className={cn(avatarVariants({ size, toned: tone !== undefined }), className)}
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
      ) : shown === 0 ? null : letters === "" ? (
        <UserRound />
      ) : (
        letters
      )}
    </span>
  );
}
