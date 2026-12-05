import { cva, type VariantProps } from "class-variance-authority";
import { Hash } from "lucide-react";
import { initials } from "@/lib/text";
import { cn } from "@/lib/utils";

const spaceIconVariants = cva(
  "flex shrink-0 items-center justify-center rounded-control border border-border bg-surface text-foreground select-none [&_svg]:size-4",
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
  // Ein Emoji oder leer; dann stehen die Initialen des Namens.
  icon: string;
  className?: string;
}

export function SpaceIcon({ name, icon, size, className }: SpaceIconProps) {
  const letters = initials(name);
  return (
    <span aria-hidden="true" className={cn(spaceIconVariants({ size }), className)}>
      {icon !== "" ? (
        <span className="text-title">{icon}</span>
      ) : letters !== "" ? (
        <span className="text-label">{letters}</span>
      ) : (
        <Hash />
      )}
    </span>
  );
}
