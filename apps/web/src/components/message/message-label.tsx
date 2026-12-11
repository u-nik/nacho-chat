import { useMessages } from "@/messages";
import type { MessageLabel as Label } from "@/types";

// How a message posted through a webhook labels itself (3.23): an emoji and a name next to the bot and its mark, never
// in their place. Missing from a pod of the previous release; then there is none.
export function MessageLabel({ label }: { label: Label | null | undefined }) {
  const messages = useMessages();
  if (label == null || (label.name === undefined && label.emoji === undefined)) {
    return null;
  }
  return (
    <span
      className="flex min-w-0 items-baseline gap-1 text-caption text-muted"
      title={messages.message.label}
      data-testid="message-label"
    >
      {label.emoji !== undefined && <span aria-hidden="true">{label.emoji}</span>}
      {label.name !== undefined && <span className="truncate">{label.name}</span>}
    </span>
  );
}
