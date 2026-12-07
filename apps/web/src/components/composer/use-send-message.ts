import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import type { OutgoingAttachment } from "@/lib/attachments";
import { failed, type OutgoingMention, type OutgoingMessage, queued, retried, settled } from "@/lib/outbox";
import { messageQueries } from "@/lib/queries/messages";
import { applyMessage } from "@/lib/queries/sync";
import { threadQueries } from "@/lib/queries/threads";

const MESSAGES_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages";
const REPLIES_PATH = `${MESSAGES_PATH}/{messageId}/replies` as const;

// Wen der Text erwähnt, mit den Namen aus dem Eingabefeld: So zeigt die Nachricht sie schon, bevor der Server sie bestätigt.
export interface SendMentions {
  mentions: readonly OutgoingMention[];
  mentionsAll: boolean;
}

export interface SendMessage {
  // `attachments`: Dateien, die schon hochgeladen sind und mit der Nachricht hinausgehen.
  send: (body: string, mentioned?: SendMentions, attachments?: readonly OutgoingAttachment[]) => void;
  // Derselbe Text unter derselben Kennung: Kam der erste Versuch doch an, antwortet der Server mit der gespeicherten Nachricht.
  retry: (entry: OutgoingMessage) => void;
  discard: (entry: OutgoingMessage) => void;
}

// Senden ist optimistisch: Die Nachricht steht sofort mit ihrer Client-ID im Cache, bis Antwort oder Event sie ersetzen; ein Fehlschlag bleibt dort stehen. Mit `threadRootId` geht sie als Antwort in diesen Thread.
export function useSendMessage(
  spaceId: string,
  conversationId: string,
  threadRootId: string | null = null,
): SendMessage {
  const queryClient = useQueryClient();
  const outboxKey =
    threadRootId === null
      ? messageQueries.outbox(spaceId, conversationId).queryKey
      : threadQueries.outbox(spaceId, conversationId, threadRootId).queryKey;
  // Nachrichten einer Konversation gehen nacheinander hinaus: Die Reihenfolge des Schreibens ist die im Verlauf. Der Lesestand (use-read-state) reiht sich in dieselbe Folge ein.
  const scope = { id: `send:${conversationId}` };

  // Antwort und Fehler gehören zu der Konversation des Aufrufs, auch wenn die Ansicht inzwischen eine andere zeigt.
  const message = $api.useMutation("post", MESSAGES_PATH, {
    scope,
    onSuccess: (sent, variables) => applyMessage(queryClient, variables.params.path.spaceId, sent, true),
    onError: (error, variables) => {
      const { path } = variables.params;
      queryClient.setQueryData(messageQueries.outbox(path.spaceId, path.conversationId).queryKey, (outbox) =>
        outbox === undefined ? outbox : failed(outbox, variables.body.clientId, error),
      );
    },
  });
  const reply = $api.useMutation("post", REPLIES_PATH, {
    scope,
    onSuccess: (sent, variables) => applyMessage(queryClient, variables.params.path.spaceId, sent, true),
    onError: (error, variables) => {
      const { path } = variables.params;
      queryClient.setQueryData(
        threadQueries.outbox(path.spaceId, path.conversationId, path.messageId).queryKey,
        (outbox) => (outbox === undefined ? outbox : failed(outbox, variables.body.clientId, error)),
      );
    },
  });

  const post = (clientId: string, body: string, attachments: readonly OutgoingAttachment[]) => {
    const content = {
      clientId,
      body,
      ...(attachments.length > 0 && { attachments: attachments.map((file) => file.id) }),
    };
    if (threadRootId === null) {
      message.mutate({ params: { path: { spaceId, conversationId } }, body: content });
    } else {
      reply.mutate({ params: { path: { spaceId, conversationId, messageId: threadRootId } }, body: content });
    }
  };

  return {
    send: (body, mentioned, attachments = []) => {
      const clientId = crypto.randomUUID();
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        queued(outbox ?? [], clientId, body, new Date(), mentioned?.mentions, mentioned?.mentionsAll, attachments),
      );
      post(clientId, body, attachments);
    },
    retry: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : retried(outbox, entry.clientId),
      );
      post(entry.clientId, entry.body, entry.attachments);
    },
    discard: (entry) => {
      queryClient.setQueryData<OutgoingMessage[]>(outboxKey, (outbox) =>
        outbox === undefined ? outbox : settled(outbox, entry.clientId),
      );
    },
  };
}
