import { MessageSquare } from "lucide-react";
import { useMessages } from "@/messages";

// Below a reply in the history of its conversation whose thread goes on: the way to the replies after it.
export function NewerReplies({ onOpen }: { onOpen: () => void }) {
  const texts = useMessages().thread.also;
  return (
    <button
      type="button"
      className="flex min-h-8 w-fit max-w-full items-center gap-2 rounded-control pr-2 pl-1 text-muted transition-colors hover:bg-surface hover:inset-ring hover:inset-ring-border pointer-coarse:min-h-touch"
      onClick={onOpen}
      data-testid="message-newer-replies"
    >
      <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
      <span className="truncate text-label font-semibold text-foreground">{texts.newer}</span>
    </button>
  );
}
