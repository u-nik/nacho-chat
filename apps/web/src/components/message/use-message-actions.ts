import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { memberLabel } from "@/lib/members";
import { closedEdit, editedBody, type MessageEdit, startedEdit, typedEdit } from "@/lib/message-edit";
import { reportMutationError } from "@/lib/queries/client";
import { cachedChannelName } from "@/lib/queries/conversations";
import { messageQueries } from "@/lib/queries/messages";
import { applyMessage, cachedMessage } from "@/lib/queries/sync";
import { threadQueries } from "@/lib/queries/threads";
import { hasReacted, withoutOwnReaction } from "@/lib/reactions";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

const MESSAGE_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}";
const REACTION_PATH = `${MESSAGE_PATH}/reactions/{emoji}` as const;

export interface MessageActionHandlers {
  copyLink: (message: Message) => void;
  // Null im Thread: Dort rückt der Lesestand nur vor.
  markUnread: ((message: Message) => void) | null;
  startEdit: (message: Message) => void;
  // Ob das Feld dieser Nachricht den Fokus nehmen soll: einmal je begonnener Bearbeitung.
  takeEditFocus: (message: Message) => boolean;
  changeEdit: (message: Message, text: string) => void;
  // `body` ist der Text, wie der Server ihn speichern würde.
  saveEdit: (message: Message, body: string) => void;
  cancelEdit: () => void;
  remove: (message: Message) => void;
  // Setzt die eigene Reaction mit diesem Emoji oder nimmt sie zurück.
  react: (message: Message, emoji: string) => void;
  showReactions: (message: Message) => void;
  // Öffnet den Thread der Nachricht; null, wo sie schon in ihrem Thread steht.
  openThread: ((message: Message) => void) | null;
}

interface MessageActions {
  handlers: MessageActionHandlers;
  // Die Nachricht, die gerade an Ort und Stelle bearbeitet wird, und was in ihrem Feld steht.
  edit: MessageEdit | null;
  // Der Text der offenen Bearbeitung, wie der Server ihn speichern würde: mit Kennungen statt Namen.
  editBody: string | null;
  // Die Nachricht, deren Änderung gerade zum Server unterwegs ist.
  savingId: string | null;
  // Woran das Speichern der offenen Bearbeitung scheiterte.
  editError: unknown;
  // Die Nachricht, zu der der Dialog „Reaktionen“ offen ist.
  reactionsOf: string | null;
  closeReactions: () => void;
}

interface ActionOptions {
  spaceId: string;
  conversationId: string;
  ownMemberId: string;
  // Der Thread, dessen Nachrichten die Aktionen gelten; null im Verlauf der Konversation.
  threadRootId: string | null;
  // Ob die Person hier `@channel` und `@here` verwenden darf.
  broadcast: boolean;
  markUnread: ((message: Message) => void) | null;
  openThread: ((message: Message) => void) | null;
  // Die Zeile mit dem Menü ist zum Platzhalter geworden: Der Fokus braucht ein neues Ziel.
  onDeleted: () => void;
}

interface MessageTarget {
  spaceId: string;
  conversationId: string;
}

// Die Aktionen an einer Nachricht. Was erlaubt ist, entscheidet der Server; die Antwort steht sofort im Cache, das Event dazu ändert dann nichts mehr.
export function useMessageActions(options: ActionOptions): MessageActions {
  const { spaceId, conversationId, ownMemberId, threadRootId, broadcast, markUnread, openThread, onDeleted } = options;
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [edit, setEdit] = useState<MessageEdit | null>(null);
  const [reactionsOf, setReactionsOf] = useState<string | null>(null);
  // Welche Bearbeitung offen ist und welche den Fokus noch nicht genommen hat: für Antworten, die später eintreffen, und für das Feld, wenn es erscheint.
  const openId = useRef<string | null>(null);
  const unfocusedId = useRef<string | null>(null);
  useEffect(() => {
    openId.current = edit?.messageId ?? null;
  }, [edit]);

  // Nach einem Fehler hat sich meist an der Nachricht oder am Channel etwas geändert: Was die Nachrichten zeigt, lädt neu.
  const reload = (path: MessageTarget) => {
    const stale = [
      messageQueries.history(path.spaceId, path.conversationId).queryKey,
      ...(threadRootId === null
        ? []
        : [
            threadQueries.replies(path.spaceId, path.conversationId, threadRootId).queryKey,
            threadQueries.detail(path.spaceId, path.conversationId, threadRootId).queryKey,
          ]),
    ];
    for (const queryKey of stale) {
      void queryClient.invalidateQueries({ queryKey, exact: true });
    }
  };

  const {
    mutate: update,
    isPending: saving,
    variables: saved,
    error: saveError,
    reset: resetEdit,
  } = $api.useMutation("patch", MESSAGE_PATH, {
    onSuccess: (message, variables) => {
      applyMessage(queryClient, variables.params.path.spaceId, message, false);
      // Nur das Feld dieser Nachricht schließt: Wer inzwischen eine andere bearbeitet, behält seines.
      setEdit((current) => closedEdit(current, variables.params.path.messageId));
    },
    // Den Fehler zeigt das Bearbeitungsfeld.
    onError: (error, variables) => {
      const { path } = variables.params;
      if (openId.current !== path.messageId) {
        // Das Feld ist nicht mehr offen (die Person bearbeitet inzwischen eine andere Nachricht): Dann sagt ein Toast, dass die Änderung nicht ankam.
        reportMutationError(messages.message.editFailed, error);
      }
      reload(path);
    },
  });
  const savedId = saved?.params.path.messageId ?? null;

  const { mutate: erase } = $api.useMutation("delete", MESSAGE_PATH, {
    meta: { errorToast: messages.message.deleteFailed },
    onSuccess: (_nothing, variables) => {
      const { path } = variables.params;
      const message = cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId);
      // Die Antwort trägt nichts: Der Platzhalter entsteht hier und wird vom Event mit dem Stand des Servers ersetzt.
      if (message !== null && message.deletedAt === null) {
        applyMessage(queryClient, path.spaceId, { ...message, body: "", deletedAt: new Date().toISOString() }, false);
      }
      onDeleted();
    },
    onError: (_error, variables) => reload(variables.params.path),
  });

  const { mutate: addReaction } = $api.useMutation("put", REACTION_PATH, {
    meta: {
      errorToast: messages.reactions.addFailed,
      errorTexts: { limit_reached: messages.reactions.limit },
    },
    onSuccess: (message, variables) => applyMessage(queryClient, variables.params.path.spaceId, message, false),
    onError: (_error, variables) => reload(variables.params.path),
  });

  const { mutate: removeReaction } = $api.useMutation("delete", REACTION_PATH, {
    meta: { errorToast: messages.reactions.removeFailed },
    onSuccess: (_nothing, variables) => {
      const { path } = variables.params;
      const message = cachedMessage(queryClient, path.spaceId, path.conversationId, path.messageId, threadRootId);
      // Die Antwort trägt nichts. Hat das Event dazu die Nachricht schon ersetzt, ändert sich hier nichts mehr.
      const without = message === null ? null : withoutOwnReaction(message, path.emoji);
      if (without !== null && without !== message) {
        applyMessage(queryClient, path.spaceId, without, false);
      }
    },
    onError: (_error, variables) => reload(variables.params.path),
  });

  const handlers = useMemo<MessageActionHandlers>(() => {
    const texts = messages.message;
    const target = (message: Message) => ({ params: { path: { spaceId, conversationId, messageId: message.id } } });
    return {
      // Die Adresse einer Nachricht baut der Server; der Client setzt sie nicht zusammen.
      copyLink: (message) => {
        const clipboard: Clipboard | undefined = navigator.clipboard;
        const refused = () =>
          toast.error(texts.copyFailed, { description: texts.copyRefused, testId: "toast-copy-failed" });
        if (clipboard === undefined) {
          refused();
          return;
        }
        clipboard
          .writeText(message.permalink)
          .then(() => toast.success(texts.linkCopied, { testId: "toast-link-copied" }), refused);
      },
      markUnread,
      startEdit: (message) => {
        resetEdit();
        unfocusedId.current = message.id;
        setEdit(startedEdit(message, (id) => cachedChannelName(queryClient, spaceId, id)));
      },
      takeEditFocus: (message) => {
        const due = unfocusedId.current === message.id;
        if (due) {
          unfocusedId.current = null;
        }
        return due;
      },
      changeEdit: (message, text) => setEdit((current) => typedEdit(current, message.id, text)),
      saveEdit: (message, body) => {
        // Derselbe Text ist keine Bearbeitung.
        if (body === message.body) {
          setEdit((current) => closedEdit(current, message.id));
          return;
        }
        update({ ...target(message), body: { body } });
      },
      cancelEdit: () => {
        resetEdit();
        setEdit(null);
      },
      remove: async (message) => {
        const confirmed = await alert({
          title: texts.confirmDelete.title,
          description:
            message.author.id === ownMemberId
              ? texts.confirmDelete.own
              : texts.confirmDelete.other(memberLabel(message.author, messages.members.deletedAccount)),
          confirm: texts.confirmDelete.confirm,
          tone: "danger",
        });
        if (confirmed) {
          erase(target(message));
        }
      },
      react: (message, emoji) => {
        const reaction = { params: { path: { spaceId, conversationId, messageId: message.id, emoji } } };
        if (hasReacted(message, emoji)) {
          removeReaction(reaction);
        } else {
          addReaction(reaction);
        }
      },
      showReactions: (message) => setReactionsOf(message.id),
      openThread,
    };
  }, [
    messages,
    queryClient,
    spaceId,
    conversationId,
    ownMemberId,
    markUnread,
    openThread,
    update,
    erase,
    addReaction,
    removeReaction,
    resetEdit,
  ]);

  const editBody = useMemo(() => (edit === null ? null : editedBody(edit, broadcast)), [edit, broadcast]);

  return {
    handlers,
    edit,
    editBody,
    savingId: saving ? savedId : null,
    editError: edit !== null && edit.messageId === savedId ? saveError : null,
    reactionsOf,
    closeReactions: () => setReactionsOf(null),
  };
}
