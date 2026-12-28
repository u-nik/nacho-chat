import { CustomStatusEmoji } from "@/components/members/custom-status-emoji";
import type { CustomStatusView } from "@/components/members/use-custom-status";
import { cn } from "@/lib/utils";

interface ConversationTitleProps {
  name: string;
  // Archived, or somebody in it is no longer active.
  dimmed: boolean;
  // The status the counterpart of a direct message gave themselves; its tooltip is that of the entry.
  status: CustomStatusView | null;
}

// The name in an entry of a list of conversations, with the counterpart's status right behind it; it takes the free
// width.
export function ConversationTitle({ name, dimmed, status }: ConversationTitleProps) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span className={cn("truncate", dimmed && "opacity-50")} data-testid="conversation-link-name">
        {name}
      </span>
      {status !== null && (
        <span className="flex shrink-0" data-testid="custom-status" data-emoji={status.status.emoji}>
          <CustomStatusEmoji emoji={status.status.emoji} customEmoji={status.status.customEmoji} />
          <span className="sr-only">{status.label}</span>
        </span>
      )}
    </span>
  );
}
