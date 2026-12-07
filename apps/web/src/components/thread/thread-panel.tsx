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
  // Die Nachricht, mit der der Thread beginnt.
  rootId: string;
  // Die Antwort, an der ein Permalink den Thread öffnet.
  anchorId: string | null;
  onClose: () => void;
}

function Loaded({ space, conversationId, rootId, anchorId, onClose }: ThreadPanelProps) {
  const state = useConversation(space, conversationId, false);
  // Wer der Konversation nicht angehört, liest auch ihre Threads nicht; die Ansicht daneben sagt, warum.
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

// Die Spalte rechts neben dem Verlauf: der Thread einer Nachricht. Sie scheitert für sich; der Verlauf daneben bleibt stehen.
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
      {/* Der Schlüssel trennt die Threads: Bearbeitungsmodus, Leseposition und Fehler gehören nicht zum nächsten. */}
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
