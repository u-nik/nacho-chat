import { ErrorPanel } from "@/components/layout/error-panel";
import type { Conversation, Message, Space } from "@/types";
import { HistoryList } from "./history-list";
import { HistoryPending } from "./history-pending";
import { useHistoryOpening } from "./use-history-opening";

interface MessageHistoryProps {
  space: Space;
  conversation: Conversation;
  // The message at which a permalink opens the history.
  anchorId: string | null;
  // The thread the person is reading at its end next to the history; null if none.
  readThreadId: string | null;
  onOpenThread: (message: Message) => void;
}

// A conversation's history. It appears only once the loaded range contains the spot where it opens; that way it is
// positioned correctly from the first frame.
export function MessageHistory({ space, conversation, anchorId, readThreadId, onOpenThread }: MessageHistoryProps) {
  const opening = useHistoryOpening(space.id, conversation, anchorId);
  if (opening.status === "pending") {
    return <HistoryPending />;
  }
  if (opening.status === "failed") {
    return <ErrorPanel error={opening.error} onRetry={opening.retry} />;
  }
  return (
    <HistoryList
      space={space}
      conversation={conversation}
      anchorId={anchorId}
      readThreadId={readThreadId}
      onOpenThread={onOpenThread}
    />
  );
}
