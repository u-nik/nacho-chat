import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { EmojiText } from "@/components/emoji/emoji-text";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { PriorityMark } from "@/components/message/priority-mark";
import { ViaMark } from "@/components/message/via-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { THREAD_SUMMARY_LENGTH } from "@/constants/chat";
import { formatRecent } from "@/lib/format";
import { said, withoutText } from "@/lib/forwarding";
import { knownCodeReader } from "@/lib/markdown-syntax";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { decodeMentions } from "@/lib/mentions";
import { unstructured } from "@/lib/plain-text";
import { shownPriority } from "@/lib/priority";
import { conversationQueries } from "@/lib/queries/conversations";
import { threadQueries } from "@/lib/queries/threads";
import { hasFormulas } from "@/lib/spaces";
import { useLocale, useMessages } from "@/messages";
import type { Space } from "@/types";

// The threads the person follows in the Space, across the pages of the API. Each leads into its conversation, with the
// thread opened next to it.
export function ThreadList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.threads;
  const locale = useLocale();
  const query = useInfiniteQuery(threadQueries.list(space.id));
  // Read only: the sidebar holds the list of the person's conversations; here it gives the threads their names.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const nameOf = useConversationName(space);

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="threads-pending" />;
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const threads = query.data.pages.flatMap((page) => page.items);
  if (threads.length === 0) {
    return (
      <div className="flex flex-col gap-1" data-testid="threads-empty">
        <p className="text-heading">{texts.empty.title}</p>
        <p className="text-muted">{texts.empty.text}</p>
      </div>
    );
  }
  const channelName = (id: string) => conversations?.items.find((entry) => entry.id === id)?.name ?? null;
  const formulas = hasFormulas(space);
  const now = new Date();
  return (
    <div className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="threads-error" />}
      <ul
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        data-testid="thread-list"
        data-complete={!query.hasNextPage}
      >
        {threads.map((thread) => {
          const { root } = thread;
          const conversation = conversations?.items.find((entry) => entry.id === root.conversationId);
          const summary = root.thread;
          const shown = said(root);
          // A root message without text carries files.
          const text =
            root.deletedAt !== null
              ? messages.message.deleted
              : shown.body === ""
                ? withoutText(shown, messages)
                : decodeMentions(
                    unstructured(shown.body, formulas),
                    shown.mentions,
                    channelName,
                    knownCodeReader(formulas),
                    shown.groupMentions,
                  ).text;
          return (
            <li key={root.id}>
              <Link
                to="/s/$slug/c/$conversationId"
                params={{ slug: space.slug, conversationId: root.conversationId }}
                search={{ thread: root.id }}
                className="flex flex-col gap-1 px-4 py-3 hover:bg-surface-raised"
                data-testid="thread-link"
                data-root-id={root.id}
                data-unread={thread.unreadCount}
              >
                <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
                  {conversation !== undefined && (
                    <>
                      <ConversationIcon kind={conversation.kind} className="size-4 shrink-0" />
                      <span className="truncate">{nameOf(conversation)}</span>
                    </>
                  )}
                  {thread.unreadCount > 0 && (
                    <Badge variant="new" className="ml-auto" data-testid="thread-unread">
                      {texts.unread({ count: thread.unreadCount })}
                    </Badge>
                  )}
                </span>
                <span className="wrap-anywhere">
                  <span className="text-label">
                    {memberLabel(root.author, messages.members.deletedAccount)}
                    {root.author.kind === "bot" && (
                      <>
                        {" "}
                        <BotBadge kind="bot" />
                      </>
                    )}
                    {root.author.guest === true && (
                      <>
                        {" "}
                        <GuestMark guest />
                      </>
                    )}
                    {root.author.kind === "external" && (
                      <>
                        {" "}
                        <ExternalMark space={externalSpaceOf(root.author)} />
                      </>
                    )}
                    {root.author.kind === "imported" && (
                      <>
                        {" "}
                        <ImportedMark kind="imported" />
                      </>
                    )}
                    {root.via != null && (
                      <>
                        {" "}
                        <ViaMark via={root.via} />
                      </>
                    )}
                    {shownPriority(root.priority) !== null && (
                      <>
                        {" "}
                        <PriorityMark priority={root.priority} />
                      </>
                    )}
                    :{" "}
                  </span>
                  <EmojiText
                    text={text}
                    customEmoji={shown.customEmoji}
                    limit={THREAD_SUMMARY_LENGTH}
                    formulas={formulas}
                  />
                </span>
                {summary !== null && (
                  <span className="text-caption text-muted">
                    {messages.thread.replies({ count: summary.replyCount })} ·{" "}
                    {messages.thread.lastReply({ when: formatRecent(locale, summary.lastReplyAt, now) })}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      {query.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            data-testid="threads-more"
          >
            {query.isFetchingNextPage ? messages.common.loadingMore : messages.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
