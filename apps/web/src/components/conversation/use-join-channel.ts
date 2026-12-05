import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { $api } from "@/lib/api/client";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface JoinChannel {
  join: () => void;
  // Gesperrt bleibt die Aktion, bis die Ansicht zum Verlauf gewechselt hat.
  busy: boolean;
}

// Tritt einem öffentlichen Channel bei: mit der eigenen Mitglieds-ID an der Route der Channel-Mitglieder.
export function useJoinChannel(space: Space, conversation: Conversation): JoinChannel {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const router = useRouter();
  // Die Antwort nennt nur das Mitglied; der Channel mit Lesestand kommt neu vom Server, auch nach einem Fehler: Meist hat sich dann an ihm etwas geändert.
  const reload = () => reloadConversation(queryClient, space.id, conversation.id).catch(() => null);

  const mutation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}",
    {
      meta: { errorToast: messages.conversation.join.failed },
      onSuccess: async () => {
        await reload();
        // Ob es die Nachricht eines Permalinks gibt, lässt sich erst jetzt prüfen: Vorher durfte die Person den Verlauf nicht lesen.
        void router.invalidate();
      },
      onError: () => void reload(),
    },
  );

  return {
    join: () =>
      mutation.mutate({
        params: { path: { spaceId: space.id, conversationId: conversation.id, memberId: space.membership.memberId } },
      }),
    busy: mutation.isPending || mutation.isSuccess,
  };
}
