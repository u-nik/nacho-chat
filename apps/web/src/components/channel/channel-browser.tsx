import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CHANNEL_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { channelSearch } from "@/lib/channels";
import { conversationQueries } from "@/lib/queries/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { ChannelRow } from "./channel-row";
import { useBrowseActions } from "./use-browse-actions";
import { useChannelSearch } from "./use-channel-search";

// "Browse channels": all public channels of the Space across all pages of the API, with a search for part of the name.
// While a new search loads, the old list stays.
export function ChannelBrowser({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.channel.browse;
  const { text, setText, query } = useChannelSearch();
  // null: there can be no channel for this input; no request is made then.
  const search = channelSearch(query);
  const list = useInfiniteQuery({
    ...conversationQueries.channels(space.id, search ?? ""),
    enabled: search !== null,
    placeholderData: keepPreviousData,
  });
  const actions = useBrowseActions(space);
  const channels = list.data?.pages.flatMap((page) => page.items) ?? [];
  // The list still belongs to the previous search.
  const stale = search !== null && list.isPlaceholderData;

  const noMatch = (
    <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="channels-empty">
      {query === "" ? texts.empty : texts.noMatch({ query })}
    </p>
  );

  const pending = <LoadingLines label={messages.loading} testId="channels-pending" />;

  return (
    <div className="flex flex-col gap-4" data-testid="channel-browser" data-query={query} data-stale={stale}>
      <Input
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label={texts.search}
        placeholder={texts.searchPlaceholder}
        maxLength={CHANNEL_NAME_INPUT_MAX_LENGTH}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="max-w-sm"
        data-testid="channel-search"
      />
      {search === null ? (
        noMatch
      ) : list.isPending ? (
        pending
      ) : list.data === undefined ? (
        <ErrorPanel error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <>
          {list.isError && <ErrorNote error={list.error} testId="channels-error" />}
          {/* The previous search found nothing and the new one is on its way: nobody knows yet whether there are
              matches. */}
          {channels.length === 0 && stale ? (
            pending
          ) : channels.length === 0 ? (
            noMatch
          ) : (
            <ul
              className={cn(
                "flex flex-col divide-y divide-border rounded-surface border border-border transition-opacity",
                stale && "opacity-50",
              )}
              aria-busy={stale || actions.busy}
              data-testid="channel-rows"
              data-complete={!list.hasNextPage}
            >
              {channels.map((channel) => (
                <ChannelRow key={channel.id} space={space} channel={channel} actions={actions} />
              ))}
            </ul>
          )}
          {list.hasNextPage && !stale && (
            <div>
              <Button
                variant="secondary"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
                data-testid="channels-more"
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
