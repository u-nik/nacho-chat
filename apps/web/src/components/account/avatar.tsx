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
  // Die Adresse des Bildes (`avatarUrl`); ohne sie, und wenn es sich nicht laden lässt, stehen die Initialen.
  src?: string | null;
  className?: string;
}

// Eine Person als Kreis: mit ihrem Bild oder, ohne eines, mit ihren Initialen.
export function Avatar({ name, src, size, className }: AvatarProps) {
  // Welche Adresse sich nicht laden ließ: Eine neue bekommt ihren eigenen Versuch.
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
