import { useInfiniteQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import { Button } from "@/components/ui/button";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { reactionQueries } from "@/lib/queries/reactions";
import { useMessages } from "@/messages";
import type { CustomEmojiRef } from "@/types";
import { ReactionEmoji } from "./reaction-emoji";

interface ReactionMembersProps {
  spaceId: string;
  conversationId: string;
  messageId: string;
  // The emoji of the Space the message shows (Message.customEmoji).
  customEmoji: readonly CustomEmojiRef[];
}

// Who reacted how, across the pages of the API. The list reloads every time it opens: events carry only the counts.
export function ReactionMembers({ spaceId, conversationId, messageId, customEmoji }: ReactionMembersProps) {
  const messages = useMessages();
  const texts = messages.reactions;
  const query = useInfiniteQuery({
    ...reactionQueries.members(spaceId, conversationId, messageId),
    staleTime: 0,
    gcTime: 0,
  });
  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="reaction-members-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const reactions = query.data.pages.flatMap((page) => page.items);
  if (reactions.length === 0) {
    return (
      <p className="text-muted" data-testid="reaction-members-empty">
        {texts.empty}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="reaction-members-error" />}
      <ul
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        data-testid="reaction-members"
        data-complete={!query.hasNextPage}
      >
        {reactions.map((reaction) => {
          const name = memberLabel(reaction.member, messages.members.deletedAccount);
          return (
            <li
              key={`${reaction.emoji}:${reaction.member.id}`}
              className="flex min-h-12 items-center gap-3 px-3 py-2"
              data-testid="reaction-member"
              data-emoji={reaction.emoji}
              data-member-id={reaction.member.id}
              data-name={name}
            >
              <span className="flex size-8 shrink-0 items-center justify-center text-title">
                <ReactionEmoji emoji={reaction.emoji} customEmoji={customEmoji} size="picker" />
              </span>
              <MemberPicture member={reaction.member} size="sm" />
              <MemberName member={reaction.member} className="text-label" testId="reaction-member-name" />
              <BotBadge kind={reaction.member.kind} />
              <GuestMark guest={reaction.member.guest} />
              <ExternalMark space={externalSpaceOf(reaction.member)} />
              <ImportedMark kind={reaction.member.kind} />
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="reaction-members-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
