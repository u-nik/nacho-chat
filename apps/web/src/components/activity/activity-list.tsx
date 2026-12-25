import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { type ActivityFilter, activityEntries, isNewReaction, rowAfterKey, visitedAt } from "@/lib/activity";
import { activityQueries } from "@/lib/queries/activity";
import { conversationQueries } from "@/lib/queries/conversations";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { ActivityRow } from "./activity-row";
import { useActivityVisit } from "./use-activity-visit";

interface ActivityListProps {
  space: Space;
  filter: ActivityFilter;
  // Up to where the person had seen their activity when they opened the view; undefined until a list says it.
  visited: string | null | undefined;
  onLoaded: (visited: string | null) => void;
}

// What concerned the person in the Space, the latest first, across the pages of the API. Each entry leads to its message;
// the arrow keys lead from one to the next.
export function ActivityList({ space, filter, visited, onLoaded }: ActivityListProps) {
  const messages = useMessages();
  const texts = messages.activity;
  const query = useInfiniteQuery(activityQueries.list(space.id, filter));
  // Read only: the sidebar holds the list of the person's conversations; here it gives the entries their place.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const nameOf = useConversationName(space);
  const rows = useRef<HTMLUListElement>(null);
  useActivityVisit(space.id, filter, query.data);

  const loaded = query.data === undefined ? undefined : visitedAt(query.data);
  useEffect(() => {
    if (visited === undefined && loaded !== undefined) {
      onLoaded(loaded);
    }
  }, [visited, loaded, onLoaded]);

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="activity-pending" avatar="sm" />;
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const entries = activityEntries(query.data);
  const empty = filter.unread ? texts.nothingUnread : texts.empty[filter.tab];
  const channelName = (id: string) => conversations?.items.find((entry) => entry.id === id)?.name ?? null;
  const now = new Date();
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const links: HTMLElement[] = [...(rows.current?.querySelectorAll("a") ?? [])];
    const focused = links.indexOf(event.currentTarget);
    const next = rowAfterKey(event.key, focused, links.length);
    if (next !== null) {
      event.preventDefault();
      links[next]?.focus();
    }
  };
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="activity-error" />}
      {entries.length === 0 ? (
        <div className="flex flex-col gap-1" data-testid="activity-empty">
          <p className="text-heading">{empty.title}</p>
          <p className="text-muted">{empty.text}</p>
        </div>
      ) : (
        <ul
          ref={rows}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="activity-list"
          data-complete={!query.hasNextPage}
        >
          {entries.map((entry) => {
            const conversation = conversations?.items.find((item) => item.id === entry.message.conversationId);
            return (
              <ActivityRow
                key={entry.message.id}
                space={space}
                entry={entry}
                isNew={isNewReaction(entry, visited === undefined ? visitedAt(query.data) : visited)}
                conversation={conversation}
                conversationName={conversation === undefined ? null : nameOf(conversation)}
                channelName={channelName}
                now={now}
                onKeyDown={onKeyDown}
              />
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="activity-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
