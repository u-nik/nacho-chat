import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { platformSearch } from "@/lib/administration";
import { administrationQueries } from "@/lib/queries/administration";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { SpaceRow } from "./space-row";
import { useSpaceSearch } from "./use-space-search";

// All Spaces of the installation across the pages of the API, with a search for part of the name or address. While a
// new search loads, the old list stays.
export function SpaceBrowser() {
  const messages = useMessages();
  const texts = messages.administration.spaces;
  const { text, setText, query } = useSpaceSearch();
  // null: there can be no Space for this input; no request is made then.
  const search = platformSearch(query);
  const list = useInfiniteQuery({
    ...administrationQueries.spaces(search ?? ""),
    enabled: search !== null,
    placeholderData: keepPreviousData,
  });
  const spaces = list.data?.pages.flatMap((page) => page.items) ?? [];
  // The list still belongs to the previous search.
  const stale = search !== null && list.isPlaceholderData;

  const noMatch = (
    <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="platform-spaces-empty">
      {query === "" ? texts.empty : texts.noMatch({ query })}
    </p>
  );

  const pending = <LoadingLines label={messages.loading} testId="platform-spaces-pending" />;

  return (
    <div className="flex flex-col gap-4" data-testid="platform-spaces" data-query={query} data-stale={stale}>
      <Input
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label={texts.search}
        placeholder={texts.searchPlaceholder}
        maxLength={NAME_INPUT_MAX_LENGTH}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="max-w-sm"
        data-testid="platform-space-search"
      />
      {search === null ? (
        noMatch
      ) : list.isPending ? (
        pending
      ) : list.data === undefined ? (
        <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <>
          {list.isError && <ErrorNote error={list.error} testId="platform-spaces-error" />}
          {/* The previous search found nothing and the new one is on its way: nobody knows yet whether there are
              matches. */}
          {spaces.length === 0 && stale ? (
            pending
          ) : spaces.length === 0 ? (
            noMatch
          ) : (
            <ul
              className={cn(
                "flex flex-col divide-y divide-border rounded-surface border border-border transition-opacity",
                stale && "opacity-50",
              )}
              aria-busy={stale}
              data-testid="platform-space-rows"
              data-complete={!list.hasNextPage}
            >
              {spaces.map((space) => (
                <SpaceRow key={space.id} space={space} />
              ))}
            </ul>
          )}
          {list.hasNextPage && !stale && (
            <div>
              <Button
                variant="secondary"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
                data-testid="platform-spaces-more"
              >
                {list.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
