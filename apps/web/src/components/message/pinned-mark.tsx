import { Pin } from "lucide-react";
import { memberLabel } from "@/lib/members";
import { useMessages } from "@/messages";
import type { MessagePin } from "@/types";

// The mark on a pinned message: who pinned it, for everyone in the conversation.
export function PinnedMark({ pin }: { pin: MessagePin }) {
  const messages = useMessages();
  const name = memberLabel(pin.by, messages.members.deletedAccount);
  return (
    <p
      className="flex min-w-0 items-center gap-1 text-caption text-muted"
      data-testid="message-pinned"
      data-pinned-by={pin.by.id}
    >
      <Pin aria-hidden="true" className="size-3 shrink-0" />
      <span className="truncate">{messages.pins.pinnedBy({ name })}</span>
    </p>
  );
}
