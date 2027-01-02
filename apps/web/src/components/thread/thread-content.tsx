import { ArrowDown, Bell, Check, LoaderCircle } from "lucide-react";
import { useMemo } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { ComposerArea } from "@/components/composer/composer-area";
import { ComposerPlaceContext } from "@/components/composer/composer-place";
import { useSendMessage } from "@/components/composer/use-send-message";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { ForwardDialog } from "@/components/forward/forward-dialog";
import { useKeywordSet } from "@/components/keywords/use-keyword-set";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { useFocusHandover } from "@/components/layout/use-focus-handover";
import { AcknowledgementsDialog } from "@/components/message/acknowledgements-dialog";
import { DayDivider } from "@/components/message/day-divider";
import { MessageRow } from "@/components/message/message-row";
import { OutgoingMessage } from "@/components/message/outgoing-message";
import { ReactionsDialog } from "@/components/message/reactions-dialog";
import { UnreadDivider } from "@/components/message/unread-divider";
import { useMessageActions } from "@/components/message/use-message-actions";
import { VersionsDialog } from "@/components/message/versions-dialog";
import { ReminderDialog } from "@/components/saved/reminder-dialog";
import { useSavedMarks } from "@/components/saved/use-saved-marks";
import { Button } from "@/components/ui/button";
import { MessageFormDialog } from "@/components/workflows/message-form-dialog";
import type { EditLast } from "@/lib/composer";
import { codeReader } from "@/lib/markdown-syntax";
import { isEditable, lastAuthor, type MessageRow as MessageRowData, messageToEdit } from "@/lib/messages";
import { canMentionChannel } from "@/lib/permissions";
import { hasFormulas } from "@/lib/spaces";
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
  // The reply at which a permalink opens the thread.
  anchorId: string | null;
  onClose: () => void;
}

// A thread in its column: the root message, below it the replies and the composer for the next one. A thread is rarely
// long: the rows of what is loaded are all in the document, and a long one loads page by page in both directions.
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
    count: thread.rows.length,
    lastQueuedAt: thread.lastQueuedAt,
    anchorId,
    atEnd: thread.atEnd,
    idle: thread.idle,
    loadNewer: thread.loadNewer,
    olderPending: thread.loadingOlder || thread.paused,
    jumping: thread.jumping,
    landed: thread.landed,
    showLatest: thread.showLatest,
  });
  const { scrollerRef } = scroll;
  // Offered whenever the end of the thread is not in view; once it is, the button goes and the thread takes its focus.
  const jumpOffered = !scroll.atBottom || !thread.atEnd;
  const jumpButton = useFocusHandover(jumpOffered, scrollerRef);
  useThreadReadState({
    spaceId: space.id,
    conversationId: conversation.id,
    rootId,
    following: thread.following,
    lastReadSeq: thread.lastReadSeq,
    noticeSeq: thread.noticeSeq,
    lastSeq: thread.lastSeq,
    atBottom: scroll.atBottom && thread.atEnd,
    sending: thread.sending,
  });
  const actions = useMessageActions({
    spaceId: space.id,
    conversationId: conversation.id,
    ownMemberId,
    threadRootId: rootId,
    broadcast: canMentionChannel(space, conversation.kind),
    codeOf: codeReader(hasFormulas(space)),
    markUnread: null,
    namesSeen: false,
    openThread: null,
    // With the message its menu is gone too: focus stays in the thread instead of falling into nothing.
    onDeleted: () => scrollerRef.current?.focus({ preventScroll: true }),
  });
  const outgoing = useSendMessage(space.id, conversation.id, rootId);
  const savedMarks = useSavedMarks(space.id);
  const keywords = useKeywordSet(space.id);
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
  // For replies the server has not confirmed yet; the account only if nothing from the person is loaded.
  const ownAuthor =
    lastAuthor([thread.root, ...thread.replies], ownMemberId) ??
    conversation.participants.find((participant) => participant.id === ownMemberId) ??
    account;
  // Only up to the end of the thread, and among its replies. The message it hangs on is only led back to: while its edit
  // is open.
  const editLast: EditLast = (returnFocus) => {
    const openId = actions.edit?.messageId ?? null;
    const root = openId === rootId && isEditable(space, thread.root) ? thread.root : null;
    const message = root ?? messageToEdit(thread.rows, space, openId === rootId ? null : openId);
    if (message === null || !thread.atEnd) {
      return false;
    }
    actions.handlers.startEdit(message, returnFocus);
    return true;
  };
  // The names in it can go into its composer (the profile card).
  const place = useMemo(() => ({ conversationId: conversation.id, threadRootId: rootId }), [conversation.id, rootId]);
  const archived = conversation.archivedAt !== null;
  const replyCount = thread.root.thread?.replyCount ?? 0;
  const rowProps = (messageId: string) => ({
    space,
    conversation,
    archived,
    // The thread itself shows what is new in it; a reply has no thread of its own.
    unreadReplies: 0,
    saved: savedMarks.get(messageId) ?? null,
    seen: null,
    keywords,
    editText: actions.edit?.messageId === messageId ? actions.edit.text : null,
    editMentions: actions.edit?.messageId === messageId ? actions.edit.mentions : null,
    editBody: actions.edit?.messageId === messageId ? actions.editBody : null,
    editEmoji: actions.edit?.messageId === messageId ? actions.editEmoji : null,
    editTurn: actions.edit?.messageId === messageId ? actions.editTurn : 0,
    saving: actions.savingId === messageId,
    editError: actions.edit?.messageId === messageId ? actions.editError : null,
    handlers: actions.handlers,
  });

  return (
    <ComposerPlaceContext value={place}>
      <ThreadHeader context={{ name, kind: conversation.kind }} onClose={onClose}>
        <Button
          variant="secondary"
          size="sm"
          className="aria-pressed:border-control aria-pressed:bg-surface-raised"
          aria-pressed={thread.following}
          title={texts.followHint}
          disabled={thread.changingFollow}
          onClick={() => thread.setFollowing(!thread.following)}
          data-testid="thread-follow"
          data-following={thread.following}
        >
          {thread.following ? <Check aria-hidden="true" /> : <Bell aria-hidden="true" />}
          {thread.following ? texts.following : texts.follow}
        </Button>
      </ThreadHeader>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollerRef}
          tabIndex={-1}
          className="isolate min-h-0 flex-1 overflow-y-auto"
          onScroll={scroll.onScroll}
          data-testid="thread-scroller"
          data-at-bottom={scroll.atBottom}
          data-at-end={thread.atEnd}
          data-first-seq={thread.replies[0]?.seq ?? 0}
          data-last-seq={thread.lastSeq}
        >
          {/* The space above and below belongs to the content, not to the scroller: what is sticky stays inside a
              scroller's padding, and a message's actions would keep further from the upper edge than in the history. */}
          <div className="flex flex-col py-3">
            <div data-testid="thread-root">
              <MessageRow row={rootRow} anchor={false} highlighted={false} {...rowProps(thread.root.id)} />
            </div>
            <div
              className="flex items-center gap-3 px-4 md:px-6 py-2"
              data-testid="thread-replies-count"
              data-count={replyCount}
            >
              <span className="text-caption font-semibold text-muted">
                {replyCount === 0 ? texts.none : texts.replies({ count: replyCount })}
              </span>
              <span aria-hidden="true" className="h-px flex-1 line-fade-out" />
            </div>
            {thread.hasOlder && (
              <div className="flex justify-center px-4 md:px-6 py-2">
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
            <ol ref={scroll.listRef} className="flex flex-col" data-testid="thread-replies">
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
                      conversation={conversation}
                      author={ownAuthor}
                      marked={false}
                      onRetry={outgoing.retry}
                      onDiscard={outgoing.discard}
                    />
                  )}
                </li>
              ))}
            </ol>
            {thread.loadingNewer && (
              <p
                role="status"
                className="flex items-center justify-center gap-2 px-6 py-2 text-caption text-muted"
                data-testid="thread-loading-newer"
              >
                <LoaderCircle aria-hidden="true" className="size-4 shrink-0" />
                {texts.loadingNewer}
              </p>
            )}
          </div>
        </div>
        {jumpOffered && (
          <Button
            variant="secondary"
            size="sm"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-raised"
            ref={jumpButton}
            onClick={scroll.jumpToEnd}
            data-testid="thread-jump-latest"
          >
            <ArrowDown aria-hidden="true" />
            {texts.jumpToLatest}
          </Button>
        )}
      </div>
      {thread.error !== null && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border px-4 md:px-6 py-2"
          data-testid="thread-error"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-label">{texts.loadFailed}</p>
            <ErrorNote error={thread.error} />
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (thread.olderFailed) {
                scroll.holdPosition();
              }
              thread.retry();
            }}
            data-testid="thread-retry"
          >
            {messages.errorView.retry}
          </Button>
        </div>
      )}
      <Area>
        <ComposerArea space={space} conversation={conversation} threadRootId={rootId} onEditLast={editLast} />
      </Area>
      <ReactionsDialog
        spaceId={space.id}
        conversationId={conversation.id}
        messageId={actions.reactionsOf}
        customEmoji={actions.reactionsEmoji}
        onClose={actions.closeReactions}
      />
      {actions.acknowledgements !== null && (
        <AcknowledgementsDialog
          key={`acknowledgements-${actions.acknowledgements.opening}`}
          spaceId={space.id}
          message={
            [thread.root, ...thread.replies].find((entry) => entry.id === actions.acknowledgements?.message.id) ??
            actions.acknowledgements.message
          }
          open={actions.acknowledgements.open}
          onClose={actions.closeAcknowledgements}
          list={() => scrollerRef.current}
        />
      )}
      {actions.versions !== null && (
        <VersionsDialog
          key={`versions-${actions.versions.opening}`}
          space={space}
          message={
            [thread.root, ...thread.replies].find((entry) => entry.id === actions.versions?.message.id) ??
            actions.versions.message
          }
          threadRootId={rootId}
          archived={archived}
          open={actions.versions.open}
          onClose={actions.closeVersions}
          list={() => scrollerRef.current}
        />
      )}
      {actions.form !== null && (
        <MessageFormDialog
          key={actions.form.opening}
          space={space}
          message={
            [thread.root, ...thread.replies].find((entry) => entry.id === actions.form?.message.id) ??
            actions.form.message
          }
          open={actions.form.open}
          onClose={actions.closeForm}
          list={() => scrollerRef.current}
        />
      )}
      {actions.forward !== null && (
        <ForwardDialog
          key={`forward-${actions.forward.opening}`}
          space={space}
          conversation={conversation}
          message={
            [thread.root, ...thread.replies].find((entry) => entry.id === actions.forward?.message.id) ??
            actions.forward.message
          }
          open={actions.forward.open}
          onClose={actions.closeForward}
          list={() => scrollerRef.current}
        />
      )}
      {actions.reminder !== null && (
        <ReminderDialog
          spaceId={space.id}
          messageId={actions.reminder.messageId}
          open={actions.reminder.open}
          onOpenChange={actions.setReminderOpen}
          fallbackFocus={() => scrollerRef.current}
        />
      )}
    </ComposerPlaceContext>
  );
}
