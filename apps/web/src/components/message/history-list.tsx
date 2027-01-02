import { useSearch } from "@tanstack/react-router";
import { ArrowDown, LoaderCircle } from "lucide-react";
import { type Ref, useEffect, useEffectEvent, useImperativeHandle, useRef } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useSendMessage } from "@/components/composer/use-send-message";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { ForwardDialog } from "@/components/forward/forward-dialog";
import { useKeywordSet } from "@/components/keywords/use-keyword-set";
import { ErrorNote } from "@/components/layout/error-note";
import { useFocusHandover } from "@/components/layout/use-focus-handover";
import { RetentionLine } from "@/components/retention/retention-line";
import { ReminderDialog } from "@/components/saved/reminder-dialog";
import { useSavedMarks } from "@/components/saved/use-saved-marks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MessageFormDialog } from "@/components/workflows/message-form-dialog";
import type { EditLast } from "@/lib/composer";
import { isChannel, isOwnChat, unreadBadge } from "@/lib/conversations";
import { codeReader } from "@/lib/markdown-syntax";
import { lastAuthor, messageToEdit } from "@/lib/messages";
import { canMentionChannel } from "@/lib/permissions";
import { lastOfOthers, namesWhoHasSeen, type SeenMark, seenByEverybody, seenMarks } from "@/lib/seen";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";
import { AcknowledgementsDialog } from "./acknowledgements-dialog";
import { DayDivider } from "./day-divider";
import { HistoryStart } from "./history-start";
import { MessageRow } from "./message-row";
import { OutgoingMessage } from "./outgoing-message";
import { ReactionsDialog } from "./reactions-dialog";
import { SeenDialog } from "./seen-dialog";
import { UnreadDivider } from "./unread-divider";
import { useAnnouncement } from "./use-announcement";
import { useCreator } from "./use-creator";
import { useHistory } from "./use-history";
import { useHistoryScroll } from "./use-history-scroll";
import { useMessageActions } from "./use-message-actions";
import { useReadState } from "./use-read-state";
import { useCoverOnLeaving } from "./use-self-deleting";
import { useUnreadReplies } from "./use-unread-replies";
import { VersionsDialog } from "./versions-dialog";

const STATUS_PILL =
  "flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-caption text-muted shadow-raised";

interface HistoryListProps {
  space: Space;
  conversation: Conversation;
  // The message at which a permalink opens the history.
  anchorId: string | null;
  onOpenThread: (message: Message) => void;
  editLast: Ref<EditLast>;
}

// A conversation's messages. Only the rows around the visible range are in the document; date, "New" divider and the
// start of the conversation belong to the row of the message they stand before, so that loading more at the top does
// not shift the reading position.
export function HistoryList({ space, conversation, anchorId, onOpenThread, editLast }: HistoryListProps) {
  const messages = useMessages();
  const texts = messages.history;
  const account = useSignedInAccount();
  const ownMemberId = space.membership.memberId;
  const name = useConversationName(space)(conversation);
  const history = useHistory(space.id, ownMemberId, conversation);
  const linkedReply = useSearch({ strict: false, select: (search) => search.reply !== undefined });
  const scroll = useHistoryScroll({
    rows: history.rows,
    anchorId,
    focusAnchor: !linkedReply,
    hasOlder: history.hasOlder,
    atEnd: history.atEnd,
    idle: history.idle,
    landed: history.landed,
    loadOlder: history.loadOlder,
    loadNewer: history.loadNewer,
    showLatest: history.showLatest,
    onUserScroll: history.readOn,
  });
  const { scrollerRef, virtualizer } = scroll;
  useCoverOnLeaving(conversation.id);
  const { markUnread } = useReadState(space.id, conversation, {
    positioned: scroll.positioned,
    atBottom: scroll.atBottom,
    lastLoadedSeq: history.lastSeq,
    lastOthersSeq: lastOfOthers(history.messages, ownMemberId),
    held: history.held,
    sending: history.sending,
    onMarkedUnread: history.holdUnreadAt,
    onReleased: history.readOn,
  });
  const actions = useMessageActions({
    spaceId: space.id,
    conversationId: conversation.id,
    ownMemberId,
    threadRootId: null,
    broadcast: canMentionChannel(space, conversation.kind),
    codeOf: codeReader(hasFormulas(space)),
    markUnread,
    namesSeen: namesWhoHasSeen(conversation, ownMemberId),
    openThread: onOpenThread,
    // With the message its menu is gone too: focus stays in the history instead of falling into nothing.
    onDeleted: () => scrollerRef.current?.focus({ preventScroll: true }),
  });
  // Only among what is loaded up to the end of the conversation: the key loads nothing.
  useImperativeHandle(editLast, () => (returnFocus) => {
    const message = history.atEnd ? messageToEdit(history.rows, space, actions.edit?.messageId ?? null) : null;
    if (message === null) {
      return false;
    }
    actions.handlers.startEdit(message, returnFocus);
    // Out of view, the row is not in the document; once it is, the field keeps itself in view.
    scroll.goToMessage(history.rows.findIndex((row) => row.kind === "message" && row.message.id === message.id));
    return true;
  });
  const outgoing = useSendMessage(space.id, conversation.id);
  const announcement = useAnnouncement(history.messages, space, history.atEnd);
  const unreadReplies = useUnreadReplies(space.id, conversation.id);
  const savedMarks = useSavedMarks(space.id);
  const keywords = useKeywordSet(space.id);
  const seenSeq = seenByEverybody(conversation, ownMemberId);
  const marks = seenSeq === null ? null : seenMarks(history.messages, ownMemberId, seenSeq, history.atEnd);
  const seenMark = (messageId: string): SeenMark | null => {
    if (marks === null) {
      return null;
    }
    if (messageId === marks.seen) {
      return namesWhoHasSeen(conversation, ownMemberId) ? "everybody" : "seen";
    }
    return messageId === marks.sent ? "sent" : "none";
  };
  const creator = useCreator(space.id, conversation, history.rows.length > 0);
  // With the notice about the marks its "Try again" goes: the history takes the focus it had.
  const marksRetry = useFocusHandover(unreadReplies.error !== null, scrollerRef);
  const unread = conversation.membership?.unreadCount ?? 0;
  // The way to the end: to what is new, and also without anything unread when the newest messages are not loaded,
  // since scrolling there would load page by page. Once there, the button goes and the history takes its focus.
  const jumpOffered = scroll.positioned && !scroll.atBottom && (unread > 0 || !history.atEnd);
  const jumpButton = useFocusHandover(jumpOffered, scrollerRef);

  // Whoever sends keeps reading at the end: the view jumps there, even from older history.
  const onSent = useEffectEvent(() => {
    history.readOn();
    scroll.jumpToEnd();
  });
  const { lastQueuedAt } = history;
  const sentAt = useRef(lastQueuedAt);
  useEffect(() => {
    if (lastQueuedAt === null) {
      return;
    }
    if (sentAt.current === null || lastQueuedAt > sentAt.current) {
      sentAt.current = lastQueuedAt;
      onSent();
    }
  }, [lastQueuedAt]);

  // For messages the server has not confirmed yet; the account only if nothing from the person is loaded.
  const ownAuthor =
    lastAuthor(history.messages, ownMemberId) ??
    conversation.participants.find((participant) => participant.id === ownMemberId) ??
    account;
  const archived = conversation.archivedAt !== null;
  const own = isOwnChat(conversation) ? messages.conversation.own : null;
  // Retention deleted what was here (3.35): nobody is to write the first message then.
  const expired = (conversation.expiredSeq ?? 0) > 0;

  return (
    <section
      className="relative flex min-h-0 flex-1 flex-col"
      aria-label={texts.label({ name })}
      data-testid="message-history"
      data-ready={scroll.positioned}
      data-at-bottom={scroll.atBottom}
      data-at-end={history.atEnd}
      data-first-seq={history.messages[0]?.seq ?? 0}
      data-last-seq={history.lastSeq}
      data-thread-marks={unreadReplies.status}
    >
      <div
        ref={scrollerRef}
        tabIndex={-1}
        className="isolate flex min-h-0 flex-1 flex-col overflow-y-auto"
        onScroll={scroll.onScroll}
        data-testid="history-scroller"
      >
        {history.rows.length === 0 && history.atEnd ? (
          <div className="m-auto flex flex-col items-center gap-2 p-6 text-center" data-testid="history-empty">
            <span className="flex size-12 items-center justify-center rounded-full border border-border bg-surface-raised">
              <ConversationIcon kind={conversation.kind} className="size-4" />
            </span>
            <p className="text-heading">{expired ? texts.empty.expired : (own?.title ?? texts.empty.title)}</p>
            {(own !== null || !expired) && (
              <p className="max-w-prose text-muted">
                {own?.text ?? (isChannel(conversation) ? texts.empty.channel({ name }) : texts.empty.direct({ name }))}
              </p>
            )}
            <RetentionLine space={space} conversation={conversation} testId="history-retention" />
          </div>
        ) : (
          <ol className="relative mt-auto w-full shrink-0" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = history.rows[item.index];
              if (row === undefined) {
                return null;
              }
              return (
                <li
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  // Not by a transform: the message's actions could not stay in view or lie above the next row.
                  className="absolute left-0 w-full"
                  style={{ top: item.start }}
                >
                  {item.index === 0 && !history.hasOlder && (
                    <HistoryStart space={space} conversation={conversation} creator={creator} />
                  )}
                  {row.startsDay && (
                    <DayDivider date={row.kind === "message" ? row.message.createdAt : row.entry.createdAt} />
                  )}
                  {row.kind === "message" ? (
                    <>
                      {row.startsUnread && <UnreadDivider />}
                      <MessageRow
                        row={row}
                        space={space}
                        conversation={conversation}
                        archived={archived}
                        anchor={row.message.id === anchorId}
                        highlighted={row.message.id === anchorId && scroll.highlighted}
                        unreadReplies={unreadReplies.counts.get(row.message.id) ?? 0}
                        saved={savedMarks.get(row.message.id) ?? null}
                        seen={seenMark(row.message.id)}
                        keywords={keywords}
                        editText={actions.edit?.messageId === row.message.id ? actions.edit.text : null}
                        editMentions={actions.edit?.messageId === row.message.id ? actions.edit.mentions : null}
                        editBody={actions.edit?.messageId === row.message.id ? actions.editBody : null}
                        editEmoji={actions.edit?.messageId === row.message.id ? actions.editEmoji : null}
                        editTurn={actions.edit?.messageId === row.message.id ? actions.editTurn : 0}
                        saving={actions.savingId === row.message.id}
                        editError={actions.edit?.messageId === row.message.id ? actions.editError : null}
                        handlers={actions.handlers}
                      />
                    </>
                  ) : (
                    <OutgoingMessage
                      row={row}
                      space={space}
                      conversation={conversation}
                      author={ownAuthor}
                      marked={marks !== null}
                      onRetry={outgoing.retry}
                      onDiscard={outgoing.discard}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {history.loadingOlder && (
        <p
          role="status"
          className={`absolute top-2 left-1/2 -translate-x-1/2 ${STATUS_PILL}`}
          data-testid="history-loading-older"
        >
          <LoaderCircle aria-hidden="true" className="size-4 shrink-0" />
          {texts.loadingOlder}
        </p>
      )}
      {/* One above the other: what loads below and the way to the end. */}
      <div className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 flex-col items-center gap-2">
        {history.loadingNewer && (
          <p role="status" className={STATUS_PILL} data-testid="history-loading-newer">
            <LoaderCircle aria-hidden="true" className="size-4 shrink-0" />
            {texts.loadingNewer}
          </p>
        )}
        {jumpOffered && (
          // A pill on the surface; what is new it counts in a badge on gradient-primary, which says it in words to
          // screen readers.
          <Button
            ref={jumpButton}
            variant="secondary"
            className="pointer-events-auto rounded-full shadow-raised"
            aria-label={unread > 0 ? texts.newMessages({ count: unread }) : undefined}
            onClick={() => {
              history.readOn();
              scroll.jumpToEnd();
            }}
            data-testid={unread > 0 ? "new-messages" : "history-jump-latest"}
          >
            <ArrowDown aria-hidden="true" />
            {unread > 0 ? texts.newMessagesShort : texts.jumpToLatest}
            {unread > 0 && (
              <Badge variant="mention" aria-hidden="true" data-testid="new-messages-count">
                {unreadBadge(unread)}
              </Badge>
            )}
          </Button>
        )}
      </div>
      {history.error !== null && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border px-4 md:px-6 py-2"
          data-testid="history-error"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-label">{texts.loadFailed}</p>
            <ErrorNote error={history.error} />
          </div>
          <Button variant="secondary" size="sm" onClick={history.retry} data-testid="history-retry">
            {messages.errorView.retry}
          </Button>
        </div>
      )}
      {unreadReplies.error !== null && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border px-6 py-2"
          data-testid="thread-marks-error"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-label">{texts.threadMarksFailed}</p>
            <ErrorNote error={unreadReplies.error} />
          </div>
          <Button
            variant="secondary"
            size="sm"
            ref={marksRetry}
            onClick={unreadReplies.retry}
            data-testid="thread-marks-retry"
          >
            {messages.errorView.retry}
          </Button>
        </div>
      )}
      <div aria-live="polite" className="sr-only" data-testid="message-announcer">
        {announcement !== null && <p key={announcement.id}>{announcement.text}</p>}
      </div>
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
            history.messages.find((entry) => entry.id === actions.acknowledgements?.message.id) ??
            actions.acknowledgements.message
          }
          open={actions.acknowledgements.open}
          onClose={actions.closeAcknowledgements}
          list={() => scrollerRef.current}
        />
      )}
      <SeenDialog
        conversation={conversation}
        ownMemberId={ownMemberId}
        seq={actions.seenOf}
        deleted={history.messages.some((entry) => entry.seq === actions.seenOf && entry.deletedAt !== null)}
        onClose={actions.closeSeen}
        list={() => scrollerRef.current}
      />
      {actions.versions !== null && (
        <VersionsDialog
          key={`versions-${actions.versions.opening}`}
          space={space}
          message={
            history.messages.find((entry) => entry.id === actions.versions?.message.id) ?? actions.versions.message
          }
          threadRootId={null}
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
          message={history.messages.find((entry) => entry.id === actions.form?.message.id) ?? actions.form.message}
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
            history.messages.find((entry) => entry.id === actions.forward?.message.id) ?? actions.forward.message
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
    </section>
  );
}
