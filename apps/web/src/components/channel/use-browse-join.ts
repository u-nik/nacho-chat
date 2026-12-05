import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { $api } from "@/lib/api/client";
import { conversationKeys } from "@/lib/queries/conversations";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

export interface BrowseJoin {
  join: (channel: Conversation) => void;
  // Der Channel, dem die Person gerade beitritt; bis er offen ist, sind alle Zeilen gesperrt.
  joiningId: string | null;
}

// Beitreten aus „Channels durchstöbern“: Danach öffnet der Channel.
export function useBrowseJoin(space: Space): BrowseJoin {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const spaceId = space.id;

  const mutation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}",
    {
      meta: { errorToast: messages.conversation.join.failed },
      onSuccess: async (_member, variables) => {
        const { conversationId } = variables.params.path;
        // Die Antwort nennt nur das Mitglied; der Channel mit Lesestand kommt neu vom Server und steht dann in der eigenen Liste. Löst das Event zum Beitritt diesen Abruf ab, trägt jener das Ergebnis ein; die Ansicht des Channels wartet darauf.
        await reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
        void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) });
        await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId } });
      },
      // Meist hat sich am Channel inzwischen etwas geändert: Die Liste zeigt dann den Stand des Servers.
      onError: () => void queryClient.invalidateQueries({ queryKey: conversationKeys.channels(spaceId) }),
    },
  );

  const busy = mutation.isPending || mutation.isSuccess;
  return {
    join: (channel) => {
      if (busy) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId, conversationId: channel.id, memberId: space.membership.memberId } },
      });
    },
    joiningId: busy ? (mutation.variables?.params.path.conversationId ?? null) : null,
  };
}
