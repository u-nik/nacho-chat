import { Megaphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";

// The mark of a channel in which only certain people may post (3.5), as a rule for announcements. A server of the
// previous release does not restrict any (`postingRestricted` missing).
export function RestrictedMark({ conversation }: { conversation: Pick<Conversation, "postingRestricted"> }) {
  const texts = useMessages().conversation.posting;
  if (conversation.postingRestricted !== true) {
    return null;
  }
  return (
    <Badge variant="muted" title={texts.restricted} data-testid="conversation-restricted">
      <Megaphone aria-hidden="true" />
      <span className="sr-only">{texts.restricted}</span>
    </Badge>
  );
}
