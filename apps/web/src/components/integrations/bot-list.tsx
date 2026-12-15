import { useInfiniteQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { botQueries } from "@/lib/queries/bots";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { BotCard } from "./bot-card";
import { BotDialog } from "./bot-dialog";
import { useBotActions } from "./use-bot-actions";

// The bots of a Space, each with its tokens, and creating a new one.
export function BotList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.integrations.bots;
  const query = useInfiniteQuery(botQueries.list(space.id));
  const actions = useBotActions(space);
  const [creating, setCreating] = useState(false);
  const region = useRef<HTMLDivElement>(null);

  const create = (
    <div>
      <Button onClick={() => setCreating(true)} data-testid="bot-create">
        <Plus aria-hidden="true" />
        {texts.create}
      </Button>
      <BotDialog
        space={space}
        bot={null}
        open={creating}
        onOpenChange={setCreating}
        fallbackFocus={() => region.current}
      />
    </div>
  );
  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="bots-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const bots = query.data.pages.flatMap((page) => page.items);
  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-4">
      {create}
      {query.isError && <ErrorNote error={query.error} testId="bots-error" />}
      {bots.length === 0 ? (
        <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="bots-empty">
          {texts.empty}
        </p>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="bot-list"
          data-complete={!query.hasNextPage}
        >
          {bots.map((bot) => (
            <BotCard key={bot.id} space={space} bot={bot} actions={actions} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="bots-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
