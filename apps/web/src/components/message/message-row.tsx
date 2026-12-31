import { MessageSquare, SmilePlus, Trash2 } from "lucide-react";
import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { CallEntry } from "@/components/call/call-entry";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { MessageAttachments } from "@/components/files/message-attachments";
import { useCoarsePointer } from "@/components/layout/use-coarse-pointer";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { BotBadge } from "@/components/members/bot-badge";
import { CustomStatusMark } from "@/components/members/custom-status-mark";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { MemberName } from "@/components/members/member-name";
import { MemberPicture } from "@/components/members/member-picture";
import { Button } from "@/components/ui/button";
import { isChannel } from "@/lib/conversations";
import { customEmojiToken, type EmojiPicture } from "@/lib/custom-emoji";
import { keepFocusIn } from "@/lib/focus";
import { type KeywordSet, NO_KEYWORDS } from "@/lib/keywords";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { type FieldMentions, NO_MENTIONS } from "@/lib/mentions";
import { hasVersions } from "@/lib/message-versions";
import { isEditable, type MessageRow as MessageRowData } from "@/lib/messages";
import { canDeleteMessage, canRemoveFile } from "@/lib/permissions";
import { pinOf } from "@/lib/pins";
import { canPost, canReply } from "@/lib/posting";
import { shownPriority } from "@/lib/priority";
import { justArrived } from "@/lib/realtime/arrivals";
import type { SeenMark as SeenMarkKind } from "@/lib/seen";
import { isSelfDeleting } from "@/lib/self-deleting";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, FileAttachment, SavedMessageMark, Space } from "@/types";
import { AlsoSentMark } from "./also-sent-mark";
import { MessageAcknowledgement } from "./message-acknowledgement";
import { MessageActions } from "./message-actions";
import { MessageBody } from "./message-body";
import { MessageButtons } from "./message-buttons";
import { MessageEditor } from "./message-editor";
import { MessageForward } from "./message-forward";
import { MessageLabel } from "./message-label";
import { MessageLinkPreviews } from "./message-link-previews";
import { MessageMenu } from "./message-menu";
import { MessageReactions } from "./message-reactions";
import { MessageTime } from "./message-time";
import { NewerReplies } from "./newer-replies";
import { PinnedMark } from "./pinned-mark";
import { PriorityMark } from "./priority-mark";
import { RepliedMark } from "./replied-mark";
import { SavedMark } from "./saved-mark";
import { SeenMark } from "./seen-mark";
import { SelfDeletingMessage } from "./self-deleting-message";
import { ThreadSummary } from "./thread-summary";
import type { MessageActionHandlers } from "./use-message-actions";
import { KEEPS_TAPS, usePress } from "./use-press";
import { ViaMark } from "./via-mark";

const NO_EMOJI: EmojiPicture[] = [];

interface MessageRowProps {
  row: MessageRowData;
  space: Space;
  // The conversation the message is in: the suggestion lists of the editing field need it.
  conversation: Conversation;
  // In an archived channel every message stays as it is.
  archived: boolean;
  // The message at which a permalink opened the history; it is highlighted only briefly.
  anchor: boolean;
  highlighted: boolean;
  // How many replies in this message's thread the person has not read; 0 if they do not follow it.
  unreadReplies: number;
  // The person's entry for the message among what they saved for later; null if they have not saved it.
  saved: SavedMessageMark | null;
  // The mark that says whether the others have seen the person's own message (specification 3.13); null where there are
  // none at all: in a channel, in a thread, and where nobody learns it.
  seen: SeenMarkKind | null;
  // The person's keywords; in their own messages they are not highlighted, because those notify nobody of them.
  keywords: KeywordSet;
  // What is in this message's editing field; null while it is not being edited.
  editText: string | null;
  // The names in it that stand for someone, and whom it has named so far.
  editMentions: FieldMentions | null;
  // The same text as the server would store it.
  editBody: string | null;
  // The emoji the names in it stand for.
  editEmoji: readonly EmojiPicture[] | null;
  // Whenever it changes, the field takes the focus again.
  editTurn: number;
  saving: boolean;
  editError: unknown;
  handlers: MessageActionHandlers;
}

// On a phone (a finger in a narrow window) only the menu button stays, at the row's top right: reacting and replying are
// in the menu.
const IN_MENU_ON_PHONE = "max-md:pointer-coarse:hidden";

// A grouped row's time shows only on hover, with focus in the row or while its menu or picker is open, with any pointer.
const GROUPED_TIME =
  "flex h-6 w-10 shrink-0 items-center justify-end text-caption text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 group-has-[[data-state=open]]:opacity-100 group-has-[[data-closing]]:opacity-100";

// Where one's own messages carry a mark, every row keeps the space for it, beside its text and its actions. In the wide
// layout that is the margin of the row.
const MARKED = "max-md:pr-6";
const MARKED_ON_PHONE = "max-md:pointer-coarse:pr-6";

// "(edited)" ends the text on its last line (DESIGN.md): the text flows, its closing paragraph inline. After a list,
// a quote or code it gets a line of its own.
const FLOWING = "inline [&>*+*]:mt-2 [&>:has(+p:last-child)]:mb-2 [&>p:last-child]:inline";

// The buttons of the toolbar draw no surface of their own: the pill is it.
const ACTION = "text-muted hover:text-foreground";

// A message in the history or in a thread. Memoized because the history re-renders on every scroll: a row changes only
// with its props.
export const MessageRow = memo(function MessageRow({
  row,
  space,
  conversation,
  archived,
  anchor,
  highlighted,
  unreadReplies,
  saved,
  seen,
  keywords,
  editText,
  editMentions,
  editBody,
  editEmoji,
  editTurn,
  saving,
  editError,
  handlers,
}: MessageRowProps) {
  const messages = useMessages();
  const editing = editText !== null;
  const { message, grouped } = row;
  const ownMemberId = space.membership.memberId;
  const author = memberLabel(message.author, messages.members.deletedAccount);
  const deleted = message.deletedAt !== null;
  const menuRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  // A message that arrived live a moment ago rises in, once: a row that renders again later stays put.
  const [live] = useState(() => justArrived(message.id));
  const { openThread } = handlers;
  const removable = !deleted && !archived && canRemoveFile(space, message.author.id);

  // A removed file takes its button along: focus stays in the message instead of falling to the start of the page. It
  // begins anew with each edit and after it: where the focus goes then is said below, and the field that went with the
  // edit is no reason to take the focus back later.
  const kept = removable ? (editing ? "edit" : "message") : null;
  useEffect(() => {
    const row = rowRef.current;
    return kept !== null && row !== null ? keepFocusIn(row) : undefined;
  }, [kept]);
  const wide = useWideLayout();
  const coarse = useCoarsePointer();
  const [menuOpen, setMenuOpen] = useState(false);
  const [reacting, setReacting] = useState(false);
  // A reply that is in the conversation as well: its thread marks that, the history what it answers.
  const place = message.conversationPlace ?? null;
  // On a touch screen, holding the message opens its menu, and a tap on one without a thread opens it, to write the first
  // reply. A thread that exists opens through its line: the replies (ThreadSummary), or what a reply answers
  // (RepliedMark). With a mouse, a click stays free for selecting text.
  const touched = coarse && !editing && !deleted;
  // Where only certain people may post, whoever may not still reads and reacts, and perhaps replies in threads (3.5).
  // Nobody replies to a message that deletes itself (3.7).
  const selfDeleting = isSelfDeleting(message);
  const mayReply = !archived && !selfDeleting && canReply(conversation);
  const startsThread = touched && openThread !== null && mayReply && message.thread === null && place === null;
  const press = usePress({
    onHold: touched ? () => setMenuOpen(true) : null,
    onTap: startsThread ? () => openThread(message) : null,
  });
  const pin = pinOf(message);

  // After editing, focus returns to where it began: to the composer or to this message's menu. With the field, the focus
  // in it is gone; whoever has gone on elsewhere while the change was on its way, also to a reaction here, stays there.
  // Within the commit that removes the field: keepFocusIn acts right after it.
  const wasEditing = useRef(editing);
  const editOver = useEffectEvent(() => {
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (lost && !handlers.returnEditFocus(message)) {
      menuRef.current?.focus();
    }
  });
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) {
      editOver();
    }
    wasEditing.current = editing;
  }, [editing]);

  if (deleted) {
    return (
      <div
        className="flex gap-3 px-4 md:px-6 py-1 text-muted"
        data-testid="message"
        data-message-id={message.id}
        data-seq={message.seq}
        data-own={message.author.id === ownMemberId}
        data-deleted="true"
      >
        <span className="flex h-6 w-10 shrink-0 items-center justify-center">
          <Trash2 aria-hidden="true" className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="flex min-h-6 items-center text-caption" data-testid="message-deleted">
            {messages.message.deleted}
          </p>
          {/* The replies to a deleted message stay reachable. */}
          {openThread !== null && <ThreadSummary message={message} unread={unreadReplies} onOpen={openThread} />}
        </div>
      </div>
    );
  }

  const edited = message.editedAt !== null;
  const versioned = hasVersions(message, ownMemberId);
  // A message with a file, or one that forwards another, does without text.
  const text = (
    <div className="min-w-0" {...(touched ? KEEPS_TAPS : {})}>
      {selfDeleting && (
        <SelfDeletingMessage
          space={space}
          conversation={conversation}
          message={message}
          onCopy={coarse ? handlers.copyText : null}
        />
      )}
      {message.body !== "" && (
        <MessageBody
          body={message.body}
          space={space}
          mentions={message.mentions}
          mentionsAll={message.mentionsAll}
          groupMentions={message.groupMentions}
          customEmoji={message.customEmoji}
          keywords={message.author.id === ownMemberId ? NO_KEYWORDS : keywords}
          inSentence={message.kind === "action"}
          {...(edited ? { className: FLOWING } : {})}
        />
      )}
      {edited && (
        <>
          {" "}
          {versioned ? (
            // As high as its line, like a mention: the message's menu has the same entry for a finger.
            <button
              type="button"
              className="cursor-pointer rounded-control text-caption text-muted underline underline-offset-2 hover:text-foreground"
              aria-label={messages.message.editedShow}
              aria-haspopup="dialog"
              onClick={() => handlers.showVersions(message)}
              data-testid="message-edited"
            >
              {messages.message.edited}
            </button>
          ) : (
            <span className="text-caption text-muted" data-testid="message-edited">
              {messages.message.edited}
            </span>
          )}
        </>
      )}
    </div>
  );
  const removeFile = removable ? (file: FileAttachment) => handlers.removeFile(message, file) : null;
  // The row a permalink leads to flashes; without motion it is normal at once and takes focus (focusPermalink).
  return (
    <div
      ref={rowRef}
      className={cn(
        "group relative flex gap-3 px-4 py-1 transition-colors hover:bg-surface-raised data-[grouped=false]:pt-3 data-[highlighted=true]:animate-flash data-[live=true]:animate-rise md:px-6 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] max-md:pointer-coarse:min-h-touch max-md:pointer-coarse:pr-12",
        seen !== null && MARKED,
      )}
      {...press}
      data-testid="message"
      data-message-id={message.id}
      data-seq={message.seq}
      data-own={message.author.id === ownMemberId}
      data-kind={message.kind}
      data-deleted="false"
      data-edited={edited}
      data-grouped={grouped}
      data-anchor={anchor}
      data-highlighted={highlighted}
      data-live={live}
      data-pinned={pin !== null}
      data-starts-thread={startsThread}
      data-also-sent={place !== null}
      data-priority={shownPriority(message.priority) ?? undefined}
    >
      {grouped ? (
        <span className={GROUPED_TIME} data-testid="message-group-time">
          <MessageTime at={message.createdAt} />
        </span>
      ) : (
        <MemberPicture member={message.author} className="self-start" />
      )}
      <div className={cn("flex min-w-0 max-w-3xl flex-1 flex-col", seen !== null && MARKED_ON_PHONE)}>
        {pin !== null && <PinnedMark pin={pin} />}
        {saved !== null && <SavedMark mark={saved} />}
        {place !== null && openThread === null && <AlsoSentMark channel={isChannel(conversation)} />}
        {!grouped && (
          <p className="flex items-baseline gap-2">
            <MemberName
              member={message.author}
              touch="row"
              className="text-label font-semibold"
              testId="message-author"
            />
            <CustomStatusMark status={message.author.customStatus} />
            <BotBadge kind={message.author.kind} />
            <GuestMark guest={message.author.guest} />
            <ExternalMark space={externalSpaceOf(message.author)} />
            <ImportedMark kind={message.author.kind} />
            <MessageLabel label={message.label} />
            <ViaMark via={message.via} />
            <PriorityMark priority={message.priority} />
            <MessageTime at={message.createdAt} className="shrink-0 text-caption text-muted" />
          </p>
        )}
        {/* Without a line of its author, the message carries its priority above its text. */}
        {grouped && <PriorityMark priority={message.priority} className="my-1" />}
        {place !== null && openThread !== null && (
          <RepliedMark spaceId={space.id} root={place.root} onOpen={() => openThread(message)} />
        )}
        {editing ? (
          <MessageEditor
            focusTurn={editTurn}
            space={space}
            conversation={conversation}
            text={editText}
            ranges={(editMentions ?? NO_MENTIONS).ranges}
            known={(editMentions ?? NO_MENTIONS).known}
            emoji={editEmoji ?? NO_EMOJI}
            body={editBody ?? editText}
            canBeEmpty={message.attachments.length > 0 || message.forwarded != null}
            attachments={message.attachments}
            onRemoveFile={removeFile}
            saving={saving}
            error={editError}
            takeFocus={() => handlers.takeEditFocus(message)}
            onChange={(text, caret, ranges) => handlers.changeEdit(message, text, caret, ranges)}
            onInsert={(range, inserted, pick) => handlers.insertEdit(message, range, inserted, pick)}
            onCopy={(start, end) => handlers.copyEdit(message, start, end)}
            onSave={(text) => handlers.saveEdit(message, text)}
            onCancel={handlers.cancelEdit}
          />
        ) : message.kind === "call" ? (
          <CallEntry message={message} space={space} conversation={conversation} />
        ) : message.kind === "action" ? (
          // An action (`/me`): the text follows the name, which is bold.
          <div className="flex min-w-0 gap-1 italic" data-testid="message-action">
            <MemberName
              member={message.author}
              // In the first message of a group, the author stands right above.
              secondary={!grouped}
              // The rows around it are close; the picture at the top of the group opens the same card.
              touch="none"
              className="shrink-0 font-semibold"
              testId="message-action-author"
            />
            {text}
          </div>
        ) : (
          text
        )}
        {/* What a message forwards is not part of its text: it stays as it is while the comment is edited. */}
        <MessageForward space={space} message={message} />
        {/* While editing, the field lists the files. */}
        {!editing && <MessageAttachments attachments={message.attachments} onRemove={removeFile} />}
        {/* A server of the previous release sends no buttons: the message shows its text. */}
        {message.actions != null && (
          <MessageButtons
            message={message}
            actions={message.actions}
            space={space}
            archived={archived}
            onOpenForm={() => handlers.openForm(message)}
          />
        )}
        <MessageLinkPreviews
          message={message}
          onRemove={
            archived || message.author.id !== ownMemberId
              ? null
              : // The card with the focused button goes: focus moves to the message's menu.
                (preview) => handlers.removePreview(message, preview, () => menuRef.current?.focus())
          }
        />
        {message.acknowledgement != null && (
          <MessageAcknowledgement
            acknowledgement={message.acknowledgement}
            canAcknowledge={!archived && message.author.id !== ownMemberId}
            onToggle={() => handlers.acknowledge(message)}
            onShow={() => handlers.showAcknowledgements(message)}
          />
        )}
        <MessageReactions
          message={message}
          spaceId={space.id}
          canReact={!archived}
          onToggle={(emoji) => handlers.react(message, emoji)}
        />
        {openThread !== null && <ThreadSummary message={message} unread={unreadReplies} onOpen={openThread} />}
        {place !== null && openThread !== null && place.root.lastReplySeq > place.threadSeq && (
          <NewerReplies onOpen={() => openThread(message)} />
        )}
      </div>
      {!editing && (
        // With the mouse, the toolbar appears when the pointer is over the row, at its top edge, so that it does not
        // cover the text; while invisible it catches no clicks. With the keyboard it is in the Tab order; it stays open
        // as long as its menu or the emoji picker is. Without a mouse it is always shown, next to the text.
        <MessageActions>
          {!archived && (
            <EmojiPicker
              label={messages.reactions.add}
              variant="ghost"
              className={IN_MENU_ON_PHONE}
              open={reacting}
              onOpenChange={setReacting}
              onPick={(emoji) => handlers.react(message, emoji)}
              spaceEmoji={{ spaceId: space.id, onPick: (emoji) => handlers.react(message, customEmojiToken(emoji.id)) }}
              testId="message-react"
            >
              <SmilePlus aria-hidden="true" />
            </EmojiPicker>
          )}
          {openThread !== null && mayReply && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={messages.thread.reply}
              title={messages.thread.reply}
              className={cn(ACTION, IN_MENU_ON_PHONE)}
              onClick={() => openThread(message)}
              data-testid="message-thread"
            >
              <MessageSquare aria-hidden="true" />
            </Button>
          )}
          <MessageMenu
            message={message}
            author={author}
            canEdit={!archived && isEditable(space, message)}
            canDelete={!archived && canDeleteMessage(space, message.author.id)}
            canReply={mayReply}
            canPin={!archived && !selfDeleting && canPost(conversation)}
            own={message.author.id === ownMemberId}
            hasVersions={versioned}
            mark={saved}
            handlers={handlers}
            triggerRef={menuRef}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            onReact={!wide && !archived ? () => setReacting(true) : null}
            canCopyText={coarse}
            sheet={!wide}
          />
        </MessageActions>
      )}
      {seen !== null && seen !== "none" && <SeenMark kind={seen} />}
    </div>
  );
});
