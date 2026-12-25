import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { conversationQueries } from "@/lib/queries/conversations";
import { savedQueries } from "@/lib/queries/saved";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { ReminderDialog } from "./reminder-dialog";
import { SavedRow } from "./saved-row";
import { useSavedActions, useSavedBusy } from "./use-saved-actions";

interface SavedListProps {
  space: Space;
  // Only what is due.
  due: boolean;
}

// The person's saved messages in the Space, the latest saved first, across the pages of the API; each can be marked as
// done and gets its reminder here.
export function SavedList({ space, due }: SavedListProps) {
  const messages = useMessages();
  const texts = messages.saved;
  const list = useInfiniteQuery(savedQueries.list(space.id, due));
  // Read only: the sidebar holds the list of the person's conversations; here it gives the messages their place.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const nameOf = useConversationName(space);
  const actions = useSavedActions(space.id);
  const busy = useSavedBusy();
  // The message whose reminder is picked in the dialog; it stays after closing, while the dialog closes.
  const [picking, setPicking] = useState<{ messageId: string; open: boolean } | null>(null);
  const region = useRef<HTMLDivElement>(null);

  if (list.isPending) {
    return <LoadingLines label={messages.loading} testId="saved-pending" />;
  }
  if (list.data === undefined) {
    return <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />;
  }
  const items = list.data.pages.flatMap((page) => page.items);
  const empty = due ? texts.nothingDue : texts.empty;
  const now = new Date();
  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-4">
      {list.isError && <ErrorNote error={list.error} testId="saved-error" />}
      {items.length === 0 ? (
        <div className="flex flex-col gap-1" data-testid="saved-empty">
          <p className="text-heading">{empty.title}</p>
          <p className="text-muted">{empty.text}</p>
        </div>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={busy}
          data-testid="saved-list"
          data-count={items.length}
          data-complete={!list.hasNextPage}
        >
          {items.map((saved) => {
            const conversation = conversations?.items.find((entry) => entry.id === saved.message.conversationId);
            return (
              <SavedRow
                key={saved.message.id}
                space={space}
                saved={saved}
                conversation={conversation}
                conversationName={conversation === undefined ? null : nameOf(conversation)}
                now={now}
                busy={busy}
                onDone={() => actions.remove(saved.message.id)}
                onPick={(at) => actions.remind(saved.message.id, at, saved.etag)}
                onCustom={() => setPicking({ messageId: saved.message.id, open: true })}
              />
            );
          })}
        </ul>
      )}
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            data-testid="saved-more"
          >
            {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
      {picking !== null && (
        <ReminderDialog
          spaceId={space.id}
          messageId={picking.messageId}
          open={picking.open}
          onOpenChange={(open) => setPicking({ ...picking, open })}
          fallbackFocus={() => region.current}
        />
      )}
    </div>
  );
}
