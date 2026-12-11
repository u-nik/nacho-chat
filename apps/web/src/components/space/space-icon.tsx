import { cva, type VariantProps } from "class-variance-authority";
import { Hash } from "lucide-react";
import { useState } from "react";
import { avatarTone } from "@/lib/avatar-tone";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const spaceIconVariants = cva(
  "flex shrink-0 items-center justify-center overflow-hidden border select-none [&_svg]:size-4",
  {
    variants: {
      // Initials on the Space's tone; a picture or an emoji on the neutral surface, as they are.
      toned: {
        true: "avatar-tone border-transparent",
        false: "border-border bg-surface text-foreground",
      },
      size: {
        sm: "size-8 rounded-control",
        md: "size-10 rounded-surface",
        lg: "size-12 rounded-surface",
      },
    },
    defaultVariants: { size: "md" },
  },
);

interface SpaceIconProps extends Omit<VariantProps<typeof spaceIconVariants>, "toned"> {
  name: string;
  // The Space's ID, whose tone the initials take (avatarTone); null for a Space that does not exist yet or that an
  // invitation shows without its ID.
  id: string | null;
  // An emoji or empty; then the initials of the name appear. If the font draws it as several glyphs, it still takes the
  // space of one.
  icon: string;
  // The address of the picture (`iconUrl`); it takes precedence over the emoji. If it does not load, whatever would
  // apply without it applies.
  src?: string | null;
  className?: string;
}

export function SpaceIcon({ name, id, icon, src, size, className }: SpaceIconProps) {
  // Which address failed to load: a new one gets its own attempt.
  const [failed, setFailed] = useState<string | null>(null);
  const letters = initials(name);
  const picture = src !== undefined && src !== null && src !== failed ? src : null;
  const tone = picture === null && icon === "" && id !== null ? avatarTone(id) : undefined;
  return (
    <span
      aria-hidden="true"
      data-testid="space-icon"
      data-picture={picture === null ? undefined : ""}
      data-tone={tone}
      className={cn(spaceIconVariants({ size, toned: tone !== undefined }), className)}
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
