import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { conversationQueries } from "@/lib/queries/conversations";
import { searchQueries } from "@/lib/queries/search";
import { filterCount, searchRequest } from "@/lib/search";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SearchHit } from "./search-hit";

const route = getRouteApi("/_app/s/$slug/search");

// Die Treffer zur Suche der Adresse, über die Seiten der API. Während eine neue Suche lädt, bleiben die alten Treffer stehen.
export function SearchResults({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.search;
  const address = route.useSearch();
  // null: In der Adresse steht nichts, wonach sich suchen ließe; gefragt wird dann nicht.
  const request = searchRequest(address);
  const list = useInfiniteQuery({
    ...searchQueries.results(space.id, request ?? { query: "" }),
    enabled: request !== null,
    placeholderData: keepPreviousData,
  });
  // Nur lesen: Die Liste der eigenen Konversationen hält die Seitenleiste; hier gibt sie den Treffern ihre Namen.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const nameOf = useConversationName(space);

  if (request === null) {
    return (
      <div className="flex flex-col gap-1" data-testid="search-start">
        <p className="text-heading">{texts.start.title}</p>
        <p className="text-muted">{texts.start.text}</p>
      </div>
    );
  }
  const pending = (
    <p role="status" className="text-muted" data-testid="search-pending">
      {texts.pending}
    </p>
  );
  if (list.isPending) {
    return pending;
  }
  if (list.data === undefined) {
    return <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />;
  }
  const hits = list.data.pages.flatMap((page) => page.items);
  // Die Treffer gehören noch zur vorigen Suche, oder dieselbe Suche fragt eben neu.
  const stale = list.isPlaceholderData || list.isRefetching;
  if (hits.length === 0) {
    // Die vorige Suche fand nichts, die neue ist unterwegs: Noch weiß niemand, ob es Treffer gibt.
    if (stale) {
      return pending;
    }
    return (
      <div className="flex flex-col gap-1" data-testid="search-empty" data-filtered={filterCount(address) > 0}>
        {list.isError && <ErrorNote error={list.error} testId="search-error" />}
        <p className="text-heading">{texts.empty.title(request.query)}</p>
        <p className="text-muted">{filterCount(address) > 0 ? texts.empty.filtered : texts.empty.text}</p>
      </div>
    );
  }
  const now = new Date();
  return (
    <div className="flex flex-col gap-4">
      {list.isError && <ErrorNote error={list.error} testId="search-error" />}
      <p role="status" className="text-caption text-muted" data-testid="search-count">
        {texts.count(hits.length, list.hasNextPage)}
      </p>
      <ul
        aria-label={texts.results}
        aria-busy={stale}
        className={cn(
          "flex flex-col divide-y divide-border rounded-surface border border-border transition-opacity",
          stale && "opacity-50",
        )}
        data-testid="search-results"
        data-query={request.query}
        data-stale={stale}
        data-complete={!list.hasNextPage}
      >
        {hits.map((hit) => {
          const conversation = conversations?.items.find((entry) => entry.id === hit.message.conversationId);
          return (
            <SearchHit
              key={hit.message.id}
              space={space}
              hit={hit}
              conversation={conversation}
              conversationName={conversation === undefined ? null : nameOf(conversation)}
              now={now}
            />
          );
        })}
      </ul>
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
            data-testid="search-more"
          >
            {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
