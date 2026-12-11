import { X } from "lucide-react";
import { type RefObject, useEffect, useId } from "react";
import { useConversation } from "@/components/conversation/use-conversation";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { useColumnEntrance } from "@/components/layout/use-column-entrance";
import { HistoryPending } from "@/components/message/history-pending";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { PinList } from "./pin-list";

interface PinsPanelProps {
  space: Space;
  conversationId: string;
  // Whether the column stands next to the history; in a narrow window it stands in place of it.
  wide: boolean;
  onClose: () => void;
  // The column, for whoever needs to know whether focus is in it.
  regionRef: RefObject<HTMLElement | null>;
  // Whether the column takes focus once it is in place: when the keyboard shortcut opened it.
  takeFocus: () => boolean;
}

function Loaded({ space, conversationId, wide }: Pick<PinsPanelProps, "space" | "conversationId" | "wide">) {
  const state = useConversation(space, conversationId, false);
  // Whoever does not belong to the conversation does not read its messages either; the view next to it says why.
  if (state.status !== "ready" || state.conversation.membership === null) {
    return state.status === "pending" ? <HistoryPending /> : null;
  }
  return <PinList space={space} conversationId={conversationId} staysOpen={wide} />;
}

// The pinned messages in the column where a thread opens otherwise; it fails on its own, the history stays.
export function PinsPanel({ space, conversationId, wide, onClose, regionRef, takeFocus }: PinsPanelProps) {
  const entrance = useColumnEntrance();
  const texts = useMessages().pins;
  const titleId = useId();
  useEffect(() => {
    if (takeFocus()) {
      regionRef.current?.focus();
    }
  }, [takeFocus, regionRef]);
  return (
    <aside
      ref={regionRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      className={cn("panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", entrance)}
      data-testid="pins"
      data-conversation-id={conversationId}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-2 border-b border-border px-4 py-3 md:px-6">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-title">
          {texts.title}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={texts.close}
          title={texts.close}
          className="text-muted hover:text-foreground"
          onClick={onClose}
          data-testid="pins-close"
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* Whatever has focus and goes (a pin taken off, an error giving way to loading) leaves it in the column. */}
        <FocusKeeper className="flex-1" testId="pins-region">
          {/* The key separates the conversations: a page loaded or an error of one does not belong to the next. */}
          <Area
            key={conversationId}
            pending={<HistoryPending />}
            fallback={(error, retry) => <ErrorPanel error={error} onRetry={retry} />}
          >
            <Loaded space={space} conversationId={conversationId} wide={wide} />
          </Area>
        </FocusKeeper>
      </div>
    </aside>
  );
}
