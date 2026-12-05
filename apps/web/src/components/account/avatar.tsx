import { cva, type VariantProps } from "class-variance-authority";
import { UserRound } from "lucide-react";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const avatarVariants = cva(
  "flex shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised text-foreground select-none [&_svg]:size-4",
  {
    variants: {
      size: {
        xs: "size-6 text-caption",
        sm: "size-8 text-caption",
        md: "size-10 text-label",
      },
    },
    defaultVariants: { size: "md" },
  },
);

interface AvatarProps extends VariantProps<typeof avatarVariants> {
  name: string;
  className?: string;
}

// Eine Person als Kreis mit ihren Initialen; Bilder kommen mit den Dateien (M4).
export function Avatar({ name, size, className }: AvatarProps) {
  const letters = initials(name);
  return (
    <span aria-hidden="true" className={cn(avatarVariants({ size }), className)}>
      {letters === "" ? <UserRound /> : letters}
    </span>
  );
}
