import { X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId } from "react";
import { Area } from "@/components/layout/area";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { useColumnEntrance } from "@/components/layout/use-column-entrance";
import { HistoryPending } from "@/components/message/history-pending";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Space } from "@/types";
import { useConversation } from "./use-conversation";

// What the conversation's view gives a column beside the history.
export interface SidePanelProps {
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

interface MembersOnlyProps {
  space: Space;
  conversationId: string;
  children: ReactNode;
}

function MembersOnly({ space, conversationId, children }: MembersOnlyProps) {
  const state = useConversation(space, conversationId, false);
  // Whoever does not belong to the conversation does not read its messages either; the view next to it says why.
  if (state.status !== "ready" || state.conversation.membership === null) {
    return state.status === "pending" ? <HistoryPending /> : null;
  }
  return children;
}

interface FrameProps extends Omit<SidePanelProps, "wide"> {
  title: string;
  closeLabel: string;
  // Names the column; its close button and its content carry it as a prefix.
  testId: string;
  // For members of the conversation alone.
  children: ReactNode;
}

// The column where a thread opens otherwise, with what the conversation gathered (its pinned messages, its files); it
// fails on its own, the history stays.
export function SidePanel({
  space,
  conversationId,
  onClose,
  regionRef,
  takeFocus,
  title,
  closeLabel,
  testId,
  children,
}: FrameProps) {
  const entrance = useColumnEntrance();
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
      data-testid={testId}
      data-conversation-id={conversationId}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-2 border-b border-border px-4 py-3 md:px-6">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-title">
          {title}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={closeLabel}
          title={closeLabel}
          className="text-muted hover:text-foreground"
          onClick={onClose}
          data-testid={`${testId}-close`}
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* Whatever has focus and goes (a pin taken off, an error giving way to loading) leaves it in the column. */}
        <FocusKeeper className="flex-1" testId={`${testId}-region`}>
          {/* The key separates the conversations: a page loaded or an error of one does not belong to the next. */}
          <Area
            key={conversationId}
            pending={<HistoryPending />}
            fallback={(error, retry) => <ErrorPanel error={error} onRetry={retry} />}
          >
            <MembersOnly space={space} conversationId={conversationId}>
              {children}
            </MembersOnly>
          </Area>
        </FocusKeeper>
      </div>
    </aside>
  );
}
