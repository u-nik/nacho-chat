import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { Dotted } from "@/components/ui/dotted";
import { formatDate } from "@/lib/format";
import { sharedChannelQueries } from "@/lib/queries/shared-channels";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";
import { useSharedChannelActions } from "./use-shared-channel-actions";

// The channels the Space shares with other Spaces (3.27), as far as the person sees them, with ending the sharing.
export function SharedChannelList({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.sharedChannels.channels;
  const query = useQuery(sharedChannelQueries.list(space.id));
  const actions = useSharedChannelActions(space);

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="shared-channels-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const channels = query.data.items;
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="shared-channels-error" />}
      {channels.length === 0 ? (
        <p
          className="rounded-surface border border-border p-6 text-center text-muted"
          data-testid="shared-channels-empty"
        >
          {texts.empty}
        </p>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="shared-channel-list"
        >
          {channels.map((channel) => (
            <li
              key={channel.conversationId}
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              data-testid="shared-channel-row"
              data-conversation-id={channel.conversationId}
              data-name={channel.name}
              data-space={channel.spaceName}
              data-origin={channel.origin}
              data-since={channel.since}
            >
              <span
                aria-hidden="true"
                className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised text-muted"
              >
                <ConversationIcon kind={channel.kind} className="size-4" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <Link
                  to="/s/$slug/c/$conversationId"
                  params={{ slug: space.slug, conversationId: channel.conversationId }}
                  className="truncate text-label hover:underline"
                  data-testid="shared-channel-link"
                >
                  <span className="sr-only">{messages.conversation.kinds[channel.kind]} </span>
                  {channel.name}
                </Link>
                <p className="truncate text-caption text-muted" data-testid="shared-channel-space">
                  <Dotted
                    parts={[
                      texts.with({ space: channel.spaceName }),
                      texts.since({ date: formatDate(locale, channel.since) }),
                    ]}
                  />
                </p>
                <p className="truncate text-caption text-muted" data-testid="shared-channel-details">
                  <Dotted
                    parts={[channel.origin ? texts.origin : texts.copy, texts.members({ count: channel.memberCount })]}
                  />
                </p>
              </div>
              <Button
                variant="dangerGhost"
                size="sm"
                disabled={actions.busy}
                onClick={() => actions.end(channel)}
                data-testid="shared-channel-end"
              >
                {texts.end}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
