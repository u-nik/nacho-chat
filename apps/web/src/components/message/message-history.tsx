import { ErrorPanel } from "@/components/layout/error-panel";
import type { Conversation, Message, Space } from "@/types";
import { HistoryList } from "./history-list";
import { HistoryPending } from "./history-pending";
import { useHistoryOpening } from "./use-history-opening";

interface MessageHistoryProps {
  space: Space;
  conversation: Conversation;
  // Die Nachricht, an der ein Permalink den Verlauf öffnet.
  anchorId: string | null;
  onOpenThread: (message: Message) => void;
}

// Der Verlauf einer Konversation. Er erscheint erst, wenn der geladene Ausschnitt die Stelle enthält, an der er öffnet; so steht er vom ersten Bild an richtig.
export function MessageHistory({ space, conversation, anchorId, onOpenThread }: MessageHistoryProps) {
  const opening = useHistoryOpening(space.id, conversation, anchorId);
  if (opening.status === "pending") {
    return <HistoryPending />;
  }
  if (opening.status === "failed") {
    return <ErrorPanel error={opening.error} onRetry={opening.retry} />;
  }
  return <HistoryList space={space} conversation={conversation} anchorId={anchorId} onOpenThread={onOpenThread} />;
}
