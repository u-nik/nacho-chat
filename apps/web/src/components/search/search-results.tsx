import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { publicConfig } from "@/lib/public-config";
import { conversationQueries } from "@/lib/queries/conversations";
import { searchQueries } from "@/lib/queries/search";
import { filterCount, missesParts, searchHits, searchRequest } from "@/lib/search";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SearchHit } from "./search-hit";

const route = getRouteApi("/_app/s/$slug/search");

// The matches for the search in the URL, across the pages of the API. While a new search loads, the old matches stay.
export function SearchResults({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.search;
  const address = route.useSearch();
  // null: the URL contains nothing that could be searched for; no request is made then.
  const request = searchRequest(address);
  const list = useInfiniteQuery({
    ...searchQueries.results(space.id, request ?? { query: "" }),
    enabled: request !== null,
    placeholderData: keepPreviousData,
  });
  // Read only: the sidebar holds the list of the person's conversations; here it gives the matches their names.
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
  const pending = <LoadingLines label={texts.pending} testId="search-pending" />;
  if (list.isPending) {
    return pending;
  }
  if (list.data === undefined) {
    return <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />;
  }
  const hits = searchHits(list.data.pages);
  // The matches still belong to the previous search, or the same search is asking again right now.
  const stale = list.isPlaceholderData || list.isRefetching;
  const missed = missesParts(list.data.pages, publicConfig.partsOfWords) && (
    <p data-testid="search-whole-words">{texts.wholeWordsOnly}</p>
  );
  if (hits.length === 0) {
    // The previous search found nothing and the new one is on its way: nobody knows yet whether there are matches.
    if (stale) {
      return pending;
    }
    // With the notice below, nobody has to read twice that parts of words were not searched.
    const advice = publicConfig.partsOfWords
      ? texts.empty.textWithParts
      : texts.empty.text({ min: LIMITS.searchBeginningLength });
    return (
      <div className="flex flex-col gap-1" data-testid="search-empty" data-filtered={filterCount(address) > 0}>
        {list.isError && <ErrorNote error={list.error} testId="search-error" />}
        <p className="text-heading">{texts.empty.title({ query: request.query })}</p>
        <p className="text-muted">{filterCount(address) > 0 ? texts.empty.filtered : advice}</p>
        {missed && <div className="text-muted">{missed}</div>}
      </div>
    );
  }
  const now = new Date();
  return (
    <div className="flex flex-col gap-4">
      {list.isError && <ErrorNote error={list.error} testId="search-error" />}
      <div role="status" className="flex flex-col gap-1 text-caption text-muted">
        <p data-testid="search-count">{(list.hasNextPage ? texts.countMore : texts.count)({ count: hits.length })}</p>
        {/* There are more matches than the server ranks; "load more" ends with these. */}
        {list.data.pages.some((page) => page.truncated) && (
          <p data-testid="search-truncated">
            {(list.data.pages[0]?.partsOfWords ? texts.mostRelevantOfAll : texts.mostRelevantOf)({
              count: LIMITS.rankedSearchResults,
            })}
          </p>
        )}
        {missed}
      </div>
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
