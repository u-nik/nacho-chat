import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { favoriteOf } from "@/lib/conversations";
import { conversationQueries } from "@/lib/queries/conversations";
import { applyFavorite } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

const PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/favorite";

interface Favorite {
  // null: there is no star to set (`favoriteOf`).
  favorite: boolean | null;
  toggle: () => void;
}

// Whether a conversation is one of the person's favorites (specification 3.24): the star belongs to their membership
// and applies on all devices.
export function useFavorite(space: Space, conversation: Conversation): Favorite {
  const texts = useMessages().favorites;
  const queryClient = useQueryClient();
  const favorite = favoriteOf(conversation);
  const path = { spaceId: space.id, conversationId: conversation.id };
  const answered = (next: boolean) => ({
    // One after the other: the star in the header and the entry in the menu both choose, and a late answer to the first
    // would otherwise undo what the second has shown.
    scope: { id: `favorite:${conversation.id}` },
    meta: { errorToast: texts.failed },
    onSuccess: (_data: unknown, variables: { params: { path: typeof path } }) => {
      const { spaceId, conversationId } = variables.params.path;
      applyFavorite(queryClient, spaceId, conversationId, next);
    },
    onError: (_error: unknown, variables: { params: { path: typeof path } }) =>
      void queryClient.invalidateQueries({
        queryKey: conversationQueries.list(variables.params.path.spaceId).queryKey,
        exact: true,
      }),
  });
  const add = $api.useMutation("put", PATH, answered(true));
  const remove = $api.useMutation("delete", PATH, answered(false));
  return {
    favorite,
    toggle: () => {
      if (favorite !== null && !add.isPending && !remove.isPending) {
        (favorite ? remove : add).mutate({ params: { path } });
      }
    },
  };
}
