import { useQuery } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { sharedChannelQueries } from "@/lib/queries/shared-channels";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";
import { useSharedChannelActions } from "./use-shared-channel-actions";

// The open invitations of other Spaces into the Space's channels (3.27), with revoking. Their links are not shown again:
// a new one is created in a channel's settings.
export function OpenChannelInvitations({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.sharedChannels.invitations;
  const query = useQuery(sharedChannelQueries.invitations(space.id));
  const actions = useSharedChannelActions(space);

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="open-channel-invitations-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const invitations = query.data.items;
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="open-channel-invitations-error" />}
      {invitations.length === 0 ? (
        <p
          className="rounded-surface border border-border p-6 text-center text-muted"
          data-testid="open-channel-invitations-empty"
        >
          {texts.empty}
        </p>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="open-channel-invitation-list"
        >
          {invitations.map((invitation) => (
            <li
              key={invitation.id}
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              data-testid="open-channel-invitation-row"
              data-invitation-id={invitation.id}
              data-conversation-id={invitation.conversationId}
              data-name={invitation.channelName}
              data-expires-at={invitation.expiresAt}
            >
              <span
                aria-hidden="true"
                className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised text-muted"
              >
                <Link2 className="size-4" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="truncate text-label">#{invitation.channelName}</p>
                <p className="truncate text-caption text-muted">
                  {texts.validUntil({ date: formatDate(locale, invitation.expiresAt) })}
                </p>
              </div>
              <Button
                variant="dangerGhost"
                size="sm"
                disabled={actions.busy}
                onClick={() => actions.revoke(invitation)}
                data-testid="open-channel-invitation-revoke"
              >
                {texts.revoke}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
