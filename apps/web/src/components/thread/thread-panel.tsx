import { useConversation } from "@/components/conversation/use-conversation";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import { HistoryPending } from "@/components/message/history-pending";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { ThreadContent } from "./thread-content";
import { ThreadHeader } from "./thread-header";

interface ThreadPanelProps {
  space: Space;
  conversationId: string;
  // The message the thread starts with.
  rootId: string;
  // The reply at which a permalink opens the thread.
  anchorId: string | null;
  onClose: () => void;
}

function Loaded({ space, conversationId, rootId, anchorId, onClose }: ThreadPanelProps) {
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
    <ThreadContent
      space={space}
      conversation={state.conversation}
      rootId={rootId}
      anchorId={anchorId}
      onClose={onClose}
    />
  );
}

// The column to the right of the history: a message's thread. It fails on its own; the history next to it stays.
export function ThreadPanel(props: ThreadPanelProps) {
  const texts = useMessages().thread;
  const { rootId, onClose } = props;
  return (
    <aside
      aria-label={texts.title}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface"
      data-testid="thread"
      data-root-id={rootId}
    >
      {/* The key separates the threads: editing mode, reading position and errors do not belong to the next one. */}
      <Area
        key={rootId}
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
