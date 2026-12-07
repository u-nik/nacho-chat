import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { $api } from "@/lib/api/client";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

interface JoinChannel {
  join: () => void;
  // The action stays disabled until the view has switched to the history.
  busy: boolean;
}

// Joins a public channel: with the person's own member ID on the route of the channel members.
export function useJoinChannel(space: Space, conversation: Conversation): JoinChannel {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const router = useRouter();
  // The response names only the member; the channel with its read state comes fresh from the server, even after an
  // error: usually something about it has changed then.
  const reload = () => reloadConversation(queryClient, space.id, conversation.id).catch(() => null);

  const mutation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members/{memberId}",
    {
      meta: { errorToast: messages.conversation.join.failed },
      onSuccess: async () => {
        await reload();
        // Whether a permalink's message exists can only be checked now: before, the person was not allowed to read the
        // history.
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
