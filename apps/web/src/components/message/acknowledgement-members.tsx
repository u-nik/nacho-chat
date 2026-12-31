import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import { Button } from "@/components/ui/button";
import { isBeforeEdit } from "@/lib/acknowledgements";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDateTime, formatRecent } from "@/lib/format";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { acknowledgementQueries } from "@/lib/queries/acknowledgements";
import { useLocale, useMessages } from "@/messages";
import type { AcknowledgementState, Message } from "@/types";

interface AcknowledgementMembersProps {
  spaceId: string;
  message: Message;
  // Who has acknowledged the message, or who has not.
  state: AcknowledgementState;
  // Closes the dialog the list stands in.
  onClose: () => void;
}

// Who has acknowledged a message and when, or who has not, across the pages of the API. The list loads every time it
// opens, and again while it is open when somebody acknowledges (reloadAcknowledgements).
export function AcknowledgementMembers({ spaceId, message, state, onClose }: AcknowledgementMembersProps) {
  const messages = useMessages();
  const texts = messages.acknowledgements;
  const locale = useLocale();
  const query = useInfiniteQuery({
    ...acknowledgementQueries.members(spaceId, message.conversationId, message.id, state),
    staleTime: 0,
    gcTime: 0,
  });

  // Retention removes a message without a trace (specification 3.35): nobody has acknowledged it any longer either.
  const gone = query.data !== undefined && hasErrorCode(query.error, "not_found");
  const leave = useEffectEvent(onClose);
  useEffect(() => {
    if (gone) {
      leave();
    }
  }, [gone]);

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="acknowledgement-members-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const entries = query.data.pages.flatMap((page) => page.items);
  const now = new Date();
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="acknowledgement-members-error" />}
      {entries.length === 0 ? (
        <p className="text-muted" data-testid="acknowledgement-members-empty">
          {texts.empty[state]}
        </p>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="acknowledgement-members"
          data-list={state}
          data-complete={!query.hasNextPage}
        >
          {entries.map(({ member, acknowledgedAt }) => {
            const beforeEdit = acknowledgedAt !== null && isBeforeEdit(acknowledgedAt, message.editedAt);
            return (
              <li
                key={member.id}
                className="flex min-h-12 items-center gap-3 px-3 py-2"
                data-testid="acknowledgement-member"
                data-member-id={member.id}
                data-name={memberLabel(member, messages.members.deletedAccount)}
                data-before-edit={beforeEdit}
              >
                <MemberPicture member={member} size="sm" />
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                  <MemberName member={member} className="text-label" testId="acknowledgement-member-name" />
                  <GuestMark guest={member.guest} />
                  <ExternalMark space={externalSpaceOf(member)} />
                  {beforeEdit && <span className="text-caption text-muted">{texts.beforeEdit}</span>}
                </span>
                {acknowledgedAt !== null && (
                  <time
                    dateTime={acknowledgedAt}
                    title={formatDateTime(locale, acknowledgedAt)}
                    className="shrink-0 text-caption text-muted"
                  >
                    {formatRecent(locale, acknowledgedAt, now)}
                  </time>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="acknowledgement-members-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
