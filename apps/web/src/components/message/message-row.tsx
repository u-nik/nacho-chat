import { Trash2 } from "lucide-react";
import { memo, useEffect, useRef } from "react";
import { Avatar } from "@/components/account/avatar";
import { memberLabel } from "@/lib/members";
import type { MessageRow as MessageRowData } from "@/lib/messages";
import { canDeleteMessage, canEditMessage } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Role } from "@/types";
import { MessageBody } from "./message-body";
import { MessageEditor } from "./message-editor";
import { MessageMenu } from "./message-menu";
import { MessageTime } from "./message-time";
import type { MessageActionHandlers } from "./use-message-actions";

interface MessageRowProps {
  row: MessageRowData;
  ownMemberId: string;
  role: Role;
  // In einem archivierten Channel bleibt jede Nachricht, wie sie ist.
  archived: boolean;
  // Die Nachricht, an der ein Permalink den Verlauf geöffnet hat; hervorgehoben ist sie nur kurz.
  anchor: boolean;
  highlighted: boolean;
  // Was im Bearbeitungsfeld dieser Nachricht steht; null, solange sie nicht bearbeitet wird.
  editText: string | null;
  saving: boolean;
  editError: unknown;
  handlers: MessageActionHandlers;
}

// Eine Nachricht im Verlauf. Gemerkt, weil der Verlauf bei jedem Rollen neu zeichnet: Eine Zeile ändert sich nur mit ihren Angaben.
export const MessageRow = memo(function MessageRow({
  row,
  ownMemberId,
  role,
  archived,
  anchor,
  highlighted,
  editText,
  saving,
  editError,
  handlers,
}: MessageRowProps) {
  const messages = useMessages();
  const editing = editText !== null;
  const { message, grouped } = row;
  const author = memberLabel(message.author, messages.members.deletedAccount);
  const deleted = message.deletedAt !== null;
  const actor = { memberId: ownMemberId, role };
  const menuRef = useRef<HTMLButtonElement>(null);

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
        className="flex items-center gap-3 px-6 py-1 text-muted"
        data-testid="message"
        data-message-id={message.id}
        data-seq={message.seq}
        data-own={message.author.id === ownMemberId}
        data-deleted="true"
      >
        <span className="flex w-10 shrink-0 justify-center">
          <Trash2 aria-hidden="true" className="size-4" />
        </span>
        <p className="text-caption" data-testid="message-deleted">
          {messages.message.deleted}
        </p>
      </div>
    );
  }

  return (
    <div
      className="group relative flex gap-3 px-6 py-1 hover:bg-surface-raised data-[highlighted=true]:bg-surface-raised"
      data-testid="message"
      data-message-id={message.id}
      data-seq={message.seq}
      data-own={message.author.id === ownMemberId}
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
        <Avatar name={message.author.name} />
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
            saving={saving}
            error={editError}
            takeFocus={() => handlers.takeEditFocus(message)}
            onChange={(text) => handlers.changeEdit(message, text)}
            onSave={(body) => handlers.saveEdit(message, body)}
            onCancel={handlers.cancelEdit}
          />
        ) : (
          <>
            <MessageBody body={message.body} />
            {message.editedAt !== null && (
              <span className="text-caption text-muted" data-testid="message-edited">
                {messages.message.edited}
              </span>
            )}
          </>
        )}
      </div>
      {!editing && (
        <div className="absolute top-1 right-6">
          <MessageMenu
            message={message}
            author={author}
            canEdit={!archived && canEditMessage(actor, message.author.id)}
            canDelete={!archived && canDeleteMessage(actor, message.author.id)}
            handlers={handlers}
            triggerRef={menuRef}
          />
        </div>
      )}
    </div>
  );
});
