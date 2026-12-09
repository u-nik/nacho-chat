import { useConversation } from "@/components/conversation/use-conversation";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import { HistoryPending } from "@/components/message/history-pending";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ThreadContent } from "./thread-content";
import { ThreadHeader } from "./thread-header";
import { useThreadOpening } from "./use-thread-opening";

interface ThreadPanelProps {
  space: Space;
  conversationId: string;
  // The message the thread starts with.
  rootId: string;
  // The reply at which a permalink opens the thread.
  anchorId: string | null;
  // Told whether the person is reading the thread at its end right now.
  onReading: (reading: boolean) => void;
  onClose: () => void;
}

function Loaded({ space, conversationId, rootId, anchorId, onReading, onClose }: ThreadPanelProps) {
  const state = useConversation(space, conversationId, false);
  // Whoever does not belong to the conversation does not read its threads either; the view next to it says why.
  if (state.status !== "ready" || state.conversation.membership === null) {
    return (
      <>
        <ThreadHeader context={null} onClose={onClose} />
        {state.status === "pending" && <HistoryPending />}
      </>
    );
  }
  return (
    <Opened
      space={space}
      conversation={state.conversation}
      rootId={rootId}
      anchorId={anchorId}
      onReading={onReading}
      onClose={onClose}
    />
  );
}

interface OpenedProps {
  space: Space;
  conversation: Conversation;
  rootId: string;
  anchorId: string | null;
  onReading: (reading: boolean) => void;
  onClose: () => void;
}

// The thread appears only once the loaded replies contain the spot where it opens; that way it is positioned
// correctly from the first frame, also at a linked reply far back in a long thread.
function Opened({ space, conversation, rootId, anchorId, onReading, onClose }: OpenedProps) {
  const opening = useThreadOpening(space.id, conversation.id, rootId, anchorId);
  if (opening.status === "pending") {
    return (
      <>
        <ThreadHeader context={null} onClose={onClose} />
        <HistoryPending />
      </>
    );
  }
  if (opening.status === "failed") {
    return (
      <>
        <ThreadHeader context={null} onClose={onClose} />
        <ErrorPanel error={opening.error} onRetry={opening.retry} />
      </>
    );
  }
  return (
    <ThreadContent
      space={space}
      conversation={conversation}
      rootId={rootId}
      anchorId={anchorId}
      onReading={onReading}
      onClose={onClose}
    />
  );
}

// The column to the right of the history: a message's thread. It fails on its own; the history next to it stays.
export function ThreadPanel(props: ThreadPanelProps) {
  const texts = useMessages().thread;
  const { rootId, anchorId, onClose } = props;
  return (
    <aside
      aria-label={texts.title}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
      data-testid="thread"
      data-root-id={rootId}
    >
      {/* The key separates the threads: editing mode, reading position and errors do not belong to the next one.
          Another permalink into the same thread reopens it at its reply. */}
      <Area
        key={`${rootId}:${anchorId ?? ""}`}
        pending={
          <>
            <ThreadHeader context={null} onClose={onClose} />
            <HistoryPending />
          </>
        }
        fallback={(error, retry) => (
          <>
            <ThreadHeader context={null} onClose={onClose} />
            <ErrorPanel error={error} onRetry={retry} />
          </>
        )}
      >
        <Loaded {...props} />
      </Area>
    </aside>
  );
}
