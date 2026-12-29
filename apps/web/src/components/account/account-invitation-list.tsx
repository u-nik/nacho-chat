import { useInfiniteQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import { accountQueries } from "@/lib/queries/account";
import { useLocale, useMessages } from "@/messages";
import { SpaceOfferRow } from "./space-offer-row";
import { useAcceptAccountInvitation } from "./use-accept-account-invitation";
import { useJoinSpace } from "./use-join-space";

interface AccountInvitationListProps {
  // After joining, for example to close the surrounding dialog.
  onAccepted?: () => void;
}

// What the person can join, each with "Join": the Spaces with an open invitation to their address, then those that the
// domain of the address opens to them (3.36). Both lists come page by page and load more together.
export function AccountInvitationList({ onAccepted }: AccountInvitationListProps) {
  const messages = useMessages();
  const locale = useLocale();
  const invitationsQuery = useInfiniteQuery(accountQueries.invitations());
  const offersQuery = useInfiniteQuery(accountQueries.joinableSpaces());
  const acceptance = useAcceptAccountInvitation(onAccepted);
  const joining = useJoinSpace(onAccepted);
  const texts = messages.accountInvitations;
  const queries = [invitationsQuery, offersQuery];

  // Both or none: a list that comes later must not push the other's "Join" away from under the pointer. Only at first:
  // whoever asks again for one that failed keeps the other in view.
  if (queries.some((query) => query.isPending && query.errorUpdateCount === 0)) {
    return (
      <p role="status" className="text-caption text-muted">
        {messages.loading}
      </p>
    );
  }
  // One of the two that cannot be loaded does not hide the other: whoever has an invitation can still accept it.
  const missing = queries.filter((query) => query.data === undefined);
  const outdated = queries.find((query) => query.data !== undefined && query.isError);
  const invitations = invitationsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const offers = offersQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const busy = acceptance.busy || joining.busy;
  const loadingMore = queries.some((query) => query.isFetchingNextPage);
  const limitReached = messages.invitation.problems.limit.text({ max: LIMITS.spacesPerAccount });
  return (
    <div className="flex flex-col gap-3" data-testid="account-invitations">
      {outdated !== undefined && <ErrorNote error={outdated.error} testId="account-invitations-error" />}
      {acceptance.error !== null && (
        <ErrorNote
          error={acceptance.error}
          testId="account-invitation-error"
          overrides={{ limit_reached: limitReached }}
        />
      )}
      {joining.error !== null && (
        <ErrorNote
          error={joining.error}
          testId="joinable-space-error"
          overrides={{ limit_reached: limitReached, not_found: texts.notOffered }}
        />
      )}
      {invitations.length === 0 && offers.length === 0 ? (
        // With one of the lists missing, nobody knows whether there is nothing.
        missing.length === 0 && (
          <p className="text-caption text-muted" data-testid="account-invitations-empty">
            {texts.empty}
          </p>
        )
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-control border border-border">
          {invitations.map((invitation) => (
            <SpaceOfferRow
              key={invitation.id}
              space={invitation.space}
              busy={busy}
              joining={acceptance.busy && acceptance.invitationId === invitation.id}
              onJoin={() => {
                joining.reset();
                acceptance.accept(invitation);
              }}
              testId="account-invitation"
              role={invitation.role}
            >
              <p className="truncate text-caption text-muted">
                {texts.invitedBy({ name: invitation.invitedBy })} ·{" "}
                {texts.expires({ date: formatDate(locale, invitation.expiresAt) })}
              </p>
              {invitation.role === "guest" && (
                <p className="truncate text-caption text-muted" data-testid="account-invitation-guest">
                  {texts.asGuest}
                </p>
              )}
            </SpaceOfferRow>
          ))}
          {offers.map((offer) => (
            <SpaceOfferRow
              key={offer.id}
              space={offer.space}
              busy={busy}
              joining={joining.busy && joining.spaceId === offer.id}
              onJoin={() => {
                acceptance.reset();
                joining.join(offer);
              }}
              testId="joinable-space"
            >
              <p className="text-caption text-muted">{texts.throughDomain}</p>
            </SpaceOfferRow>
          ))}
        </ul>
      )}
      {missing.some((query) => query.isPending) ? (
        <p role="status" className="text-caption text-muted">
          {messages.loading}
        </p>
      ) : (
        missing.length > 0 && (
          <ErrorPanel
            error={missing[0]?.error}
            onRetry={() => {
              for (const query of missing) {
                void query.refetch();
              }
            }}
          />
        )
      )}
      {queries.some((query) => query.hasNextPage) && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={loadingMore}
            onClick={() => {
              for (const query of queries.filter((candidate) => candidate.hasNextPage)) {
                void query.fetchNextPage();
              }
            }}
          >
            {loadingMore ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
