import { Bell, BellRing, LoaderCircle } from "lucide-react";
import { useMemo } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Composer } from "@/components/composer/composer";
import { useSendMessage } from "@/components/composer/use-send-message";
import { ArchivedNotice } from "@/components/conversation/archived-notice";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { DayDivider } from "@/components/message/day-divider";
import { MessageRow } from "@/components/message/message-row";
import { OutgoingMessage } from "@/components/message/outgoing-message";
import { ReactionsDialog } from "@/components/message/reactions-dialog";
import { UnreadDivider } from "@/components/message/unread-divider";
import { useMessageActions } from "@/components/message/use-message-actions";
import { Button } from "@/components/ui/button";
import { authorName, type MessageRow as MessageRowData } from "@/lib/messages";
import { canMentionChannel } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ThreadHeader } from "./thread-header";
import { useThread } from "./use-thread";
import { useThreadReadState } from "./use-thread-read-state";
import { useThreadScroll } from "./use-thread-scroll";

interface ThreadContentProps {
  space: Space;
  conversation: Conversation;
  rootId: string;
  // Die Antwort, an der ein Permalink den Thread öffnet.
  anchorId: string | null;
  onClose: () => void;
}

// Ein Thread in seiner Spalte: die Ausgangsnachricht, darunter die Antworten und das Eingabefeld für die nächste. Ein Thread ist selten lang; seine Zeilen stehen alle im Dokument.
export function ThreadContent({ space, conversation, rootId, anchorId, onClose }: ThreadContentProps) {
  const messages = useMessages();
  const texts = messages.thread;
  const account = useSignedInAccount();
  const ownMemberId = space.membership.memberId;
  const name = useConversationName(space)(conversation);
  const thread = useThread(space.id, ownMemberId, conversation.id, rootId);
  const scroll = useThreadScroll({
    firstKey: thread.rows[0]?.key ?? null,
    lastKey: thread.rows.at(-1)?.key ?? null,
    lastQueuedAt: thread.lastQueuedAt,
    anchorId,
  });
  const { scrollerRef } = scroll;
  useThreadReadState({
    spaceId: space.id,
    conversationId: conversation.id,
    rootId,
    following: thread.following,
    lastReadSeq: thread.lastReadSeq,
    lastSeq: thread.lastSeq,
    atBottom: scroll.atBottom && thread.atEnd,
    sending: thread.sending,
  });
  const actions = useMessageActions({
    spaceId: space.id,
    conversationId: conversation.id,
    ownMemberId,
    threadRootId: rootId,
    broadcast: canMentionChannel(space.membership.role, space.settings, conversation.kind),
    markUnread: null,
    openThread: null,
    // Mit der Nachricht ist auch ihr Menü weg: Der Fokus bleibt im Thread, statt ins Leere zu fallen.
    onDeleted: () => scrollerRef.current?.focus({ preventScroll: true }),
  });
  const outgoing = useSendMessage(space.id, conversation.id, rootId);
  const rootRow = useMemo<MessageRowData>(
    () => ({
      kind: "message",
      key: thread.root.id,
      message: thread.root,
      grouped: false,
      startsDay: false,
      startsUnread: false,
    }),
    [thread.root],
  );
  const ownName =
    authorName(thread.replies, ownMemberId) ??
    conversation.participants.find((participant) => participant.id === ownMemberId)?.name ??
    account.name;
  const archived = conversation.archivedAt !== null;
  const replyCount = thread.root.thread?.replyCount ?? 0;
  const rowProps = (messageId: string) => ({
    space,
    archived,
    editText: actions.edit?.messageId === messageId ? actions.edit.text : null,
    editBody: actions.edit?.messageId === messageId ? actions.editBody : null,
    saving: actions.savingId === messageId,
    editError: actions.edit?.messageId === messageId ? actions.editError : null,
    handlers: actions.handlers,
  });

  return (
    <>
      <ThreadHeader context={name} onClose={onClose}>
        <Button
          variant="secondary"
          size="sm"
          aria-pressed={thread.following}
          title={texts.followHint}
          disabled={thread.changingFollow}
          onClick={() => thread.setFollowing(!thread.following)}
          data-testid="thread-follow"
          data-following={thread.following}
        >
          {thread.following ? <BellRing aria-hidden="true" /> : <Bell aria-hidden="true" />}
          {thread.following ? texts.following : texts.follow}
        </Button>
      </ThreadHeader>
      <div
        ref={scrollerRef}
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto py-3"
        onScroll={scroll.onScroll}
        data-testid="thread-scroller"
        data-at-bottom={scroll.atBottom}
        data-at-end={thread.atEnd}
        data-last-seq={thread.lastSeq}
      >
        <div data-testid="thread-root">
          <MessageRow row={rootRow} anchor={false} highlighted={false} {...rowProps(thread.root.id)} />
        </div>
        <div className="flex items-center gap-3 px-6 py-2" data-testid="thread-replies-count" data-count={replyCount}>
          <span className="text-caption text-muted">{replyCount === 0 ? texts.none : texts.replies(replyCount)}</span>
          <span aria-hidden="true" className="h-px flex-1 bg-border" />
        </div>
        {thread.hasOlder && (
          <div className="flex justify-center px-6 py-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={thread.loadingOlder}
              onClick={() => {
                scroll.holdPosition();
                thread.loadOlder();
              }}
              data-testid="thread-load-older"
            >
              {thread.loadingOlder && <LoaderCircle aria-hidden="true" />}
              {thread.loadingOlder ? messages.common.loadingMore : texts.loadOlder}
            </Button>
          </div>
        )}
        <ol className="flex flex-col" data-testid="thread-replies">
          {thread.rows.map((row) => (
            <li key={row.key}>
              {row.startsDay && (
                <DayDivider date={row.kind === "message" ? row.message.createdAt : row.entry.createdAt} />
              )}
              {row.kind === "message" ? (
                <>
                  {row.startsUnread && <UnreadDivider />}
                  <MessageRow
                    row={row}
                    anchor={row.message.id === anchorId}
                    highlighted={row.message.id === anchorId}
                    {...rowProps(row.message.id)}
                  />
                </>
              ) : (
                <OutgoingMessage
                  row={row}
                  space={space}
                  author={ownName}
                  onRetry={outgoing.retry}
                  onDiscard={outgoing.discard}
                />
              )}
            </li>
          ))}
        </ol>
      </div>
      {thread.error !== null && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border px-6 py-2"
          data-testid="thread-error"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-label">{texts.loadFailed}</p>
            <ErrorNote error={thread.error} />
          </div>
          <Button variant="secondary" size="sm" onClick={thread.retry} data-testid="thread-retry">
            {messages.errorView.retry}
          </Button>
        </div>
      )}
      <Area>
        {archived ? <ArchivedNotice /> : <Composer space={space} conversation={conversation} threadRootId={rootId} />}
      </Area>
      <ReactionsDialog
        spaceId={space.id}
        conversationId={conversation.id}
        messageId={actions.reactionsOf}
        onClose={actions.closeReactions}
      />
    </>
  );
}
