import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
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

// „Channels durchstöbern“: alle öffentlichen Channels des Space über alle Seiten der API, mit Suche nach einem Teil des Namens. Während eine neue Suche lädt, bleibt die alte Liste stehen.
export function ChannelBrowser({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.channel.browse;
  const { text, setText, query } = useChannelSearch();
  // null: Zu dieser Eingabe kann es keinen Channel geben; gefragt wird dann nicht.
  const search = channelSearch(query);
  const list = useInfiniteQuery({
    ...conversationQueries.channels(space.id, search ?? ""),
    enabled: search !== null,
    placeholderData: keepPreviousData,
  });
  const actions = useBrowseActions(space);
  const channels = list.data?.pages.flatMap((page) => page.items) ?? [];
  // Die Liste gehört noch zur vorigen Suche.
  const stale = search !== null && list.isPlaceholderData;

  const noMatch = (
    <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="channels-empty">
      {query === "" ? texts.empty : texts.noMatch(query)}
    </p>
  );

  const pending = (
    <p role="status" className="text-muted" data-testid="channels-pending">
      {messages.loading}
    </p>
  );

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
          {/* Die vorige Suche fand nichts, die neue ist unterwegs: Noch weiß niemand, ob es Treffer gibt. */}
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
