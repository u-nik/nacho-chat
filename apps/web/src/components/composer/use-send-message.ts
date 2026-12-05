import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { failed, type OutgoingMessage, queued, retried, settled } from "@/lib/outbox";
import { messageQueries } from "@/lib/queries/messages";
import { applyMessage } from "@/lib/queries/sync";

export interface SendMessage {
  send: (body: string) => void;
  // Derselbe Text unter derselben Kennung: Kam der erste Versuch doch an, antwortet der Server mit der gespeicherten Nachricht.
  retry: (entry: OutgoingMessage) => void;
  discard: (entry: OutgoingMessage) => void;
}

// Senden ist optimistisch: Die Nachricht steht sofort mit ihrer Client-ID im Cache, bis Antwort oder Event sie ersetzen; ein Fehlschlag bleibt dort stehen.
export function useSendMessage(spaceId: string, conversationId: string): SendMessage {
  const queryClient = useQueryClient();
  const outboxKey = messageQueries.outbox(spaceId, conversationId).queryKey;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages", {
    // Nachrichten einer Konversation gehen nacheinander hinaus: Die Reihenfolge des Schreibens ist die im Verlauf. Der Lesestand (use-read-state) reiht sich in dieselbe Folge ein.
    scope: { id: `send:${conversationId}` },
    // Antwort und Fehler gehören zu der Konversation des Aufrufs, auch wenn die Ansicht inzwischen eine andere zeigt.
    onSuccess: (message, variables) => applyMessage(queryClient, variables.params.path.spaceId, message, true),
    onError: (error, variables) => {
      const { path } = variables.params;
      queryClient.setQueryData(messageQueries.outbox(path.spaceId, path.conversationId).queryKey, (outbox) =>
        outbox === undefined ? outbox : failed(outbox, variables.body.clientId, error),
      );
    },
  });

  const post = (clientId: string, body: string) =>
    mutation.mutate({ params: { path: { spaceId, conversationId } }, body: { clientId, body } });

  return {
    send: (body) => {
      const clientId = crypto.randomUUID();
      queryClient.setQueryData(outboxKey, (outbox) => queued(outbox ?? [], clientId, body, new Date()));
      post(clientId, body);
    },
    retry: (entry) => {
      queryClient.setQueryData(outboxKey, (outbox) =>
        outbox === undefined ? outbox : retried(outbox, entry.clientId),
      );
      post(entry.clientId, entry.body);
    },
    discard: (entry) => {
      queryClient.setQueryData(outboxKey, (outbox) =>
        outbox === undefined ? outbox : settled(outbox, entry.clientId),
      );
    },
  };
}
