import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";

// Der Trenner „Neu“ vor der ersten ungelesenen Nachricht.
export function UnreadDivider() {
  const messages = useMessages();
  return (
    <div className="flex items-center gap-3 px-6 py-1" data-testid="unread-divider">
      <span aria-hidden="true" className="h-px flex-1 bg-accent" />
      <Badge variant="accent">{messages.history.unreadDivider}</Badge>
    </div>
  );
}
