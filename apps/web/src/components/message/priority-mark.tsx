import { Flag, type LucideIcon, Siren } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { type MessagePriority, shownPriority } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

const LOOKS: Record<MessagePriority, { variant: "warning" | "danger"; icon: LucideIcon; tone: string }> = {
  important: { variant: "warning", icon: Flag, tone: "text-warning" },
  urgent: { variant: "danger", icon: Siren, tone: "text-danger" },
};

interface PriorityMarkProps {
  // As the server sent it: missing from a pod of the previous release, and perhaps a level this client does not know.
  priority: MessagePriority | null | undefined;
  className?: string;
}

// The mark on a message its author sent as important or urgent (specification 3.7), wherever messages are listed. The
// icon and the word say it; the color only makes it quicker to find. A standard message has none.
export function PriorityMark({ priority, className }: PriorityMarkProps) {
  const texts = useMessages().priority;
  const shown = shownPriority(priority);
  if (shown === null) {
    return null;
  }
  const { variant, icon: Icon, tone } = LOOKS[shown];
  return (
    <Badge variant={variant} className={cn("font-normal", className)} data-testid="priority" data-priority={shown}>
      <Icon aria-hidden="true" className={tone} />
      {texts.levels[shown]}
    </Badge>
  );
}
