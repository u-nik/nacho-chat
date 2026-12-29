import { useInfiniteQuery } from "@tanstack/react-query";
import { Link2, Mail } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { GuestMark } from "@/components/members/guest-mark";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { guestLastDay } from "@/lib/invitations";
import { can } from "@/lib/permissions";
import { invitationQueries } from "@/lib/queries/invitations";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";
import { useInvitationActions } from "./use-invitation-actions";

// A Space's open invitations across all pages of the API, with withdrawing and sending again.
export function InvitationList({ space }: { space: Space }) {
  const messages = useMessages();
  const locale = useLocale();
  const query = useInfiniteQuery(invitationQueries.list(space.id));
  const actions = useInvitationActions(space);
  const texts = messages.invitations.list;

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="invitations-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const invitations = query.data.pages.flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="invitations-error" />}
      {invitations.length === 0 ? (
        <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="invitations-empty">
          {texts.empty}
        </p>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="invitation-list"
          data-complete={!query.hasNextPage}
        >
          {invitations.map((invitation) => {
            const byEmail = invitation.kind === "email";
            const Icon = byEmail ? Mail : Link2;
            const expires = texts.expires({ date: formatDate(locale, invitation.expiresAt) });
            const { uses, maxUses } = invitation;
            const used = maxUses == null ? texts.uses({ count: uses }) : texts.usesOf({ count: uses, max: maxUses });
            const guest = invitation.role === "guest";
            // Of a private channel the person does not belong to, the invitation says only that it is one more.
            const channelCount = invitation.channelCount;
            // A guest invitation says into how many channels and until when; the expiry concerns the link itself.
            const guestTerms = guest
              ? [
                  texts.channels({ count: channelCount }),
                  ...(invitation.guestUntil == null
                    ? []
                    : [messages.members.guestUntil({ date: formatDate(locale, guestLastDay(invitation.guestUntil)) })]),
                ].join(" · ")
              : null;
            return (
              <li
                key={invitation.id}
                className="flex flex-wrap items-center gap-3 px-4 py-3"
                data-testid="invitation-row"
                data-kind={invitation.kind}
                data-email={invitation.email ?? undefined}
                data-expires-at={invitation.expiresAt}
                data-uses={invitation.uses}
                data-max-uses={invitation.maxUses ?? undefined}
                data-role={invitation.role}
                data-channels={guest ? channelCount : undefined}
                data-guest-until={invitation.guestUntil ?? undefined}
              >
                <span
                  aria-hidden="true"
                  className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised text-muted"
                >
                  <Icon className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <p className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-label">{invitation.email ?? texts.link}</span>
                    <GuestMark guest={guest} />
                  </p>
                  {guestTerms !== null && (
                    <p className="truncate text-caption text-muted" data-testid="invitation-guest-terms">
                      {guestTerms}
                    </p>
                  )}
                  <p className="truncate text-caption text-muted">{byEmail ? expires : `${expires} · ${used}`}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {/* An invitation as a guest is sent again only by whoever may invite guests. */}
                  {byEmail && (!guest || can(space, "guests.manage")) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={actions.busy}
                      onClick={() => actions.resend(invitation)}
                      data-testid="invitation-resend"
                    >
                      {texts.resend}
                    </Button>
                  )}
                  <Button
                    variant="dangerGhost"
                    size="sm"
                    disabled={actions.busy}
                    onClick={() => actions.revoke(invitation)}
                    data-testid="invitation-revoke"
                  >
                    {texts.revoke}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="invitations-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
