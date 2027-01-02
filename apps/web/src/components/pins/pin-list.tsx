import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { EmojiText } from "@/components/emoji/emoji-text";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { MessageLabel } from "@/components/message/message-label";
import { MessageTime } from "@/components/message/message-time";
import { PriorityMark } from "@/components/message/priority-mark";
import { ViaMark } from "@/components/message/via-mark";
import { Button } from "@/components/ui/button";
import { THREAD_SUMMARY_LENGTH } from "@/constants/chat";
import { keptDirects } from "@/lib/directs";
import { formatRecent } from "@/lib/format";
import { said, withoutText } from "@/lib/forwarding";
import { knownCodeReader } from "@/lib/markdown-syntax";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { decodeMentions } from "@/lib/mentions";
import { pinOf } from "@/lib/pins";
import { unstructured } from "@/lib/plain-text";
import { conversationQueries } from "@/lib/queries/conversations";
import { pinQueries } from "@/lib/queries/pins";
import { hasFormulas } from "@/lib/spaces";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";

interface PinListProps {
  space: Space;
  conversationId: string;
  // In a narrow window the column stands in place of the history and makes room for the message.
  staysOpen: boolean;
}

// The pinned messages of a conversation, newest pin first; each leads to its message's permalink.
export function PinList({ space, conversationId, staysOpen }: PinListProps) {
  const messages = useMessages();
  const texts = messages.pins;
  const locale = useLocale();
  const search = useSearch({ strict: false });
  const query = useInfiniteQuery(pinQueries.list(space.id, conversationId));
  // Read only: the sidebar holds the person's conversations; here they name the channels a text refers to.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="pins-pending" className="px-6 py-3" />;
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const pinned = query.data.pages.flatMap((page) => page.items);
  // A reload that failed after the first page shows above whatever is there, also above "nothing pinned".
  const failed = query.isError && (
    <div className="px-6 pt-3">
      <ErrorNote error={query.error} testId="pins-error" />
    </div>
  );
  if (pinned.length === 0) {
    return (
      <>
        {failed}
        <div className="flex flex-col gap-1 px-6 py-3" data-testid="pins-empty">
          <p className="text-heading">{texts.empty.title}</p>
          <p className="text-muted">{texts.empty.text}</p>
        </div>
      </>
    );
  }
  const channelName = (id: string) => conversations?.items.find((entry) => entry.id === id)?.name ?? null;
  const formulas = hasFormulas(space);
  const now = new Date();
  return (
    <>
      {failed}
      <ul className="flex flex-col divide-y divide-border" data-testid="pin-list" data-complete={!query.hasNextPage}>
        {pinned.map((message) => {
          const pin = pinOf(message);
          const shown = said(message);
          // A message without text carries files.
          const text =
            shown.body === ""
              ? withoutText(shown, messages)
              : decodeMentions(
                  unstructured(shown.body, formulas),
                  shown.mentions,
                  channelName,
                  knownCodeReader(formulas),
                  shown.groupMentions,
                ).text;
          return (
            <li key={message.id}>
              <Link
                to="/s/$slug/c/$conversationId/m/$messageId"
                params={{ slug: space.slug, conversationId, messageId: message.id }}
                search={{ ...keptDirects(search), ...(staysOpen ? { pins: true } : {}) }}
                className="flex flex-col gap-1 px-6 py-3 hover:bg-surface-raised"
                data-testid="pin-link"
                data-message-id={message.id}
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="truncate text-label">
                    {memberLabel(message.author, messages.members.deletedAccount)}
                  </span>
                  <BotBadge kind={message.author.kind} />
                  <GuestMark guest={message.author.guest} />
                  <ExternalMark space={externalSpaceOf(message.author)} />
                  <ImportedMark kind={message.author.kind} />
                  <MessageLabel label={message.label} />
                  <ViaMark via={message.via} />
                  <PriorityMark priority={message.priority} />
                  <MessageTime at={message.createdAt} className="shrink-0 text-caption text-muted" />
                </span>
                {message.threadRootId !== null && <span className="text-caption text-muted">{texts.reply}</span>}
                <span className="wrap-anywhere">
                  <EmojiText
                    text={text}
                    customEmoji={shown.customEmoji}
                    limit={THREAD_SUMMARY_LENGTH}
                    formulas={formulas}
                  />
                </span>
                {pin !== null && (
                  <span className="text-caption text-muted" data-testid="pin-by" data-pinned-by={pin.by.id}>
                    {texts.pinnedAt({
                      name: memberLabel(pin.by, messages.members.deletedAccount),
                      when: formatRecent(locale, pin.at, now),
                    })}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <div className="px-6 py-3">
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="pins-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </>
  );
}
