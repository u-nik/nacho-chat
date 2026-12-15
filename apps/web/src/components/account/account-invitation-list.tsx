import { useInfiniteQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { SpaceIcon } from "@/components/space/space-icon";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import { accountQueries } from "@/lib/queries/account";
import { useLocale, useMessages } from "@/messages";
import { useAcceptAccountInvitation } from "./use-accept-account-invitation";

interface AccountInvitationListProps {
  // After joining, for example to close the surrounding dialog.
  onAccepted?: () => void;
}

// Open invitations to the person's own address, across all pages, each with "Join".
export function AccountInvitationList({ onAccepted }: AccountInvitationListProps) {
  const messages = useMessages();
  const locale = useLocale();
  const query = useInfiniteQuery(accountQueries.invitations());
  const acceptance = useAcceptAccountInvitation(onAccepted);
  const texts = messages.accountInvitations;

  if (query.isPending) {
    return (
      <p role="status" className="text-caption text-muted">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const invitations = query.data.pages.flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-3" data-testid="account-invitations">
      {query.isError && <ErrorNote error={query.error} />}
      {acceptance.error !== null && (
        <ErrorNote
          error={acceptance.error}
          testId="account-invitation-error"
          overrides={{ limit_reached: messages.invitation.problems.limit.text(LIMITS.spacesPerAccount) }}
        />
      )}
      {invitations.length === 0 ? (
        <p className="text-caption text-muted" data-testid="account-invitations-empty">
          {texts.empty}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-control border border-border">
          {invitations.map((invitation) => (
            <li
              key={invitation.id}
              className="flex items-center gap-3 p-3"
              data-testid="account-invitation"
              data-space-name={invitation.space.name}
              data-role={invitation.role}
            >
              <SpaceIcon
                id={null}
                name={invitation.space.name}
                icon={invitation.space.icon}
                src={invitation.space.iconUrl}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="truncate text-label">{invitation.space.name}</p>
                <p className="truncate text-caption text-muted">
                  {texts.invitedBy(invitation.invitedBy)} · {texts.expires(formatDate(locale, invitation.expiresAt))}
                </p>
                {invitation.role === "guest" && (
                  <p className="truncate text-caption text-muted" data-testid="account-invitation-guest">
                    {texts.asGuest}
                  </p>
                )}
              </div>
              <Button
                size="sm"
                aria-label={texts.acceptSpace(invitation.space.name)}
                disabled={acceptance.busy}
                aria-busy={acceptance.busy && acceptance.invitationId === invitation.id}
                onClick={() => acceptance.accept(invitation)}
                data-testid="account-invitation-accept"
              >
                {texts.accept}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
