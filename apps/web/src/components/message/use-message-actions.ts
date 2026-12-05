import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { memberLabel } from "@/lib/members";
import { closedEdit, type MessageEdit, startedEdit, typedEdit } from "@/lib/message-edit";
import { historyMessages } from "@/lib/messages";
import { reportMutationError } from "@/lib/queries/client";
import { messageQueries } from "@/lib/queries/messages";
import { applyMessage } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

const MESSAGE_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}";

export interface MessageActionHandlers {
  copyLink: (message: Message) => void;
  markUnread: (message: Message) => void;
  startEdit: (message: Message) => void;
  // Ob das Feld dieser Nachricht den Fokus nehmen soll: einmal je begonnener Bearbeitung.
  takeEditFocus: (message: Message) => boolean;
  changeEdit: (message: Message, text: string) => void;
  // `body` ist der Text, wie der Server ihn speichern würde.
  saveEdit: (message: Message, body: string) => void;
  cancelEdit: () => void;
  remove: (message: Message) => void;
}

interface MessageActions {
  handlers: MessageActionHandlers;
  // Die Nachricht, die gerade an Ort und Stelle bearbeitet wird, und was in ihrem Feld steht.
  edit: MessageEdit | null;
  // Die Nachricht, deren Änderung gerade zum Server unterwegs ist.
  savingId: string | null;
  // Woran das Speichern der offenen Bearbeitung scheiterte.
  editError: unknown;
}

interface ActionOptions {
  spaceId: string;
  conversationId: string;
  ownMemberId: string;
  markUnread: (message: Message) => void;
  // Die Zeile mit dem Menü ist zum Platzhalter geworden: Der Fokus braucht ein neues Ziel.
  onDeleted: () => void;
}

// Die Aktionen an einer Nachricht. Was erlaubt ist, entscheidet der Server; die Antwort steht sofort im Verlauf, das Event dazu ändert dann nichts mehr.
export function useMessageActions(options: ActionOptions): MessageActions {
  const { spaceId, conversationId, ownMemberId, markUnread, onDeleted } = options;
  const messages = useMessages();
  const queryClient = useQueryClient();
  const [edit, setEdit] = useState<MessageEdit | null>(null);
  // Welche Bearbeitung offen ist und welche den Fokus noch nicht genommen hat: für Antworten, die später eintreffen, und für das Feld, wenn es erscheint.
  const openId = useRef<string | null>(null);
  const unfocusedId = useRef<string | null>(null);
  useEffect(() => {
    openId.current = edit?.messageId ?? null;
  }, [edit]);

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
    // Den Fehler zeigt das Bearbeitungsfeld. Meist hat sich an der Nachricht oder am Channel etwas geändert: Der Verlauf lädt neu.
    onError: (error, variables) => {
      const { path } = variables.params;
      if (openId.current !== path.messageId) {
        // Das Feld ist nicht mehr offen (die Person bearbeitet inzwischen eine andere Nachricht): Dann sagt ein Toast, dass die Änderung nicht ankam.
        reportMutationError(messages.message.editFailed, error);
      }
      void queryClient.invalidateQueries({
        queryKey: messageQueries.history(path.spaceId, path.conversationId).queryKey,
        exact: true,
      });
    },
  });
  const savedId = saved?.params.path.messageId ?? null;

  const { mutate: erase } = $api.useMutation("delete", MESSAGE_PATH, {
    meta: { errorToast: messages.message.deleteFailed },
    onSuccess: (_nothing, variables) => {
      const { path } = variables.params;
      const history = queryClient.getQueryData(messageQueries.history(path.spaceId, path.conversationId).queryKey);
      const message = historyMessages(history).find((entry) => entry.id === path.messageId);
      // Die Antwort trägt nichts: Der Platzhalter entsteht hier und wird vom Event mit dem Stand des Servers ersetzt.
      if (message !== undefined && message.deletedAt === null) {
        applyMessage(queryClient, path.spaceId, { ...message, body: "", deletedAt: new Date().toISOString() }, false);
      }
      onDeleted();
    },
    onError: (_error, variables) => {
      const { path } = variables.params;
      void queryClient.invalidateQueries({
        queryKey: messageQueries.history(path.spaceId, path.conversationId).queryKey,
        exact: true,
      });
    },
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
        setEdit(startedEdit(message));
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
    };
  }, [messages, spaceId, conversationId, ownMemberId, markUnread, update, erase, resetEdit]);

  return {
    handlers,
    edit,
    savingId: saving ? savedId : null,
    editError: edit !== null && edit.messageId === savedId ? saveError : null,
  };
}
