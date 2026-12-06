import { MessageSquareReply, SmilePlus, Trash2 } from "lucide-react";
import { memo, useEffect, useRef } from "react";
import { Avatar } from "@/components/account/avatar";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { MessageAttachments } from "@/components/files/message-attachments";
import { Button } from "@/components/ui/button";
import { memberLabel } from "@/lib/members";
import type { MessageRow as MessageRowData } from "@/lib/messages";
import { canDeleteMessage, canEditMessage } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { MessageBody } from "./message-body";
import { MessageEditor } from "./message-editor";
import { MessageMenu } from "./message-menu";
import { MessageReactions } from "./message-reactions";
import { MessageTime } from "./message-time";
import { ThreadSummary } from "./thread-summary";
import type { MessageActionHandlers } from "./use-message-actions";

interface MessageRowProps {
  row: MessageRowData;
  space: Space;
  // In einem archivierten Channel bleibt jede Nachricht, wie sie ist.
  archived: boolean;
  // Die Nachricht, an der ein Permalink den Verlauf geöffnet hat; hervorgehoben ist sie nur kurz.
  anchor: boolean;
  highlighted: boolean;
  // Was im Bearbeitungsfeld dieser Nachricht steht; null, solange sie nicht bearbeitet wird.
  editText: string | null;
  // Derselbe Text, wie der Server ihn speichern würde.
  editBody: string | null;
  saving: boolean;
  editError: unknown;
  handlers: MessageActionHandlers;
}

const ACTIONS = cn(
  "flex shrink-0 gap-1 self-start",
  "pointer-fine:pointer-events-none pointer-fine:absolute pointer-fine:-top-3 pointer-fine:right-6 pointer-fine:opacity-0",
  "pointer-fine:group-hover:pointer-events-auto pointer-fine:group-hover:opacity-100",
  "pointer-fine:group-focus-within:pointer-events-auto pointer-fine:group-focus-within:opacity-100",
  "pointer-fine:has-[[data-state=open]]:pointer-events-auto pointer-fine:has-[[data-state=open]]:opacity-100",
);

// Eine Nachricht im Verlauf oder in einem Thread. Gemerkt, weil der Verlauf bei jedem Rollen neu zeichnet: Eine Zeile ändert sich nur mit ihren Angaben.
export const MessageRow = memo(function MessageRow({
  row,
  space,
  archived,
  anchor,
  highlighted,
  editText,
  editBody,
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
  const actor = { memberId: ownMemberId, role: space.membership.role };
  const menuRef = useRef<HTMLButtonElement>(null);
  const { openThread } = handlers;

  // Nach dem Bearbeiten geht der Fokus dorthin zurück, wo es begann: an das Menü dieser Nachricht.
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current && !editing) {
      menuRef.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  if (deleted) {
    return (
      <div
        className="flex gap-3 px-6 py-1 text-muted"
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
          {/* Die Antworten auf eine gelöschte Nachricht bleiben erreichbar. */}
          {openThread !== null && <ThreadSummary message={message} onOpen={openThread} />}
        </div>
      </div>
    );
  }

  // Eine Nachricht mit Datei kommt ohne Text aus.
  const body =
    message.body === "" ? null : (
      <MessageBody body={message.body} space={space} mentions={message.mentions} mentionsAll={message.mentionsAll} />
    );
  return (
    <div
      className="group relative flex gap-3 px-6 py-1 hover:bg-surface-raised data-[highlighted=true]:bg-surface-raised"
      data-testid="message"
      data-message-id={message.id}
      data-seq={message.seq}
      data-own={message.author.id === ownMemberId}
      data-kind={message.kind}
      data-deleted="false"
      data-edited={message.editedAt !== null}
      data-grouped={grouped}
      data-anchor={anchor}
      data-highlighted={highlighted}
    >
      {grouped ? (
        <span className="flex h-6 w-10 shrink-0 items-center justify-end text-caption text-muted pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
          <MessageTime at={message.createdAt} />
        </span>
      ) : (
        <Avatar name={message.author.name} src={message.author.avatarUrl} />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {!grouped && (
          <p className="flex items-baseline gap-2">
            <span className="truncate text-label" data-testid="message-author">
              {author}
            </span>
            <MessageTime at={message.createdAt} className="shrink-0 text-caption text-muted" />
          </p>
        )}
        {editing ? (
          <MessageEditor
            text={editText}
            body={editBody ?? editText}
            canBeEmpty={message.attachments.length > 0}
            saving={saving}
            error={editError}
            takeFocus={() => handlers.takeEditFocus(message)}
            onChange={(text) => handlers.changeEdit(message, text)}
            onSave={(text) => handlers.saveEdit(message, text)}
            onCancel={handlers.cancelEdit}
          />
        ) : (
          <>
            {message.kind === "action" ? (
              // Eine Handlung (`/me`): Der Text steht hinter dem Namen.
              <div className="flex min-w-0 gap-1 italic" data-testid="message-action">
                <span className="shrink-0">{author}</span>
                {body}
              </div>
            ) : (
              body
            )}
            {message.editedAt !== null && (
              <span className="text-caption text-muted" data-testid="message-edited">
                {messages.message.edited}
              </span>
            )}
          </>
        )}
        <MessageAttachments attachments={message.attachments} />
        <MessageReactions message={message} canReact={!archived} onToggle={(emoji) => handlers.react(message, emoji)} />
        {openThread !== null && <ThreadSummary message={message} onOpen={openThread} />}
      </div>
      {!editing && (
        // Mit der Maus erscheint die Leiste beim Überfahren der Zeile, an deren oberem Rand, damit sie den Text nicht verdeckt; unsichtbar fängt sie keine Klicks ab. Mit der Tastatur steht sie in der Reihenfolge der Tab-Taste; offen bleibt sie, solange ihr Menü oder die Emoji-Auswahl es ist. Ohne Maus steht sie immer da, neben dem Text.
        <div className={ACTIONS}>
          {!archived && (
            <EmojiPicker
              label={messages.reactions.add}
              variant="secondary"
              onPick={(emoji) => handlers.react(message, emoji)}
              testId="message-react"
            >
              <SmilePlus aria-hidden="true" />
            </EmojiPicker>
          )}
          {openThread !== null && !archived && (
            <Button
              variant="secondary"
              size="icon"
              aria-label={messages.thread.reply}
              title={messages.thread.reply}
              onClick={() => openThread(message)}
              data-testid="message-thread"
            >
              <MessageSquareReply aria-hidden="true" />
            </Button>
          )}
          <MessageMenu
            message={message}
            author={author}
            canEdit={!archived && canEditMessage(actor, message.author.id)}
            canDelete={!archived && canDeleteMessage(actor, message.author.id)}
            canReply={!archived}
            handlers={handlers}
            triggerRef={menuRef}
          />
        </div>
      )}
    </div>
  );
});
