import { Link2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";

// The mark of a conversation shared with another Space (3.27): what is said here is copied there, and the other way
// around. A server of the previous release does not share (`shared` missing).
export function SharedMark({ conversation }: { conversation: Pick<Conversation, "shared"> }) {
  const texts = useMessages().conversation;
  const shared = conversation.shared;
  if (shared == null) {
    return null;
  }
  return (
    <Badge
      variant="muted"
      className="max-w-64"
      data-testid="conversation-shared"
      data-space={shared.spaceName}
      data-origin={shared.origin}
    >
      <Link2 aria-hidden="true" />
      <span className="truncate">{texts.sharedWith({ space: shared.spaceName })}</span>
    </Badge>
  );
}
