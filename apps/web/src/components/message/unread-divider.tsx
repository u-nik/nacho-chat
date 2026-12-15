import { Badge } from "@/components/ui/badge";
import { useMessages } from "@/messages";

// The "New" divider before the first unread message.
export function UnreadDivider() {
  const messages = useMessages();
  return (
    <div className="flex items-center gap-2 px-4 py-2 md:px-6" data-testid="unread-divider">
      <span aria-hidden="true" className="h-0.5 flex-1 rounded-full line-fade-accent" />
      <Badge variant="new">{messages.history.unreadDivider}</Badge>
    </div>
  );
}
