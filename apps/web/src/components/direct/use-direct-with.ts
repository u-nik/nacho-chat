import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { $api } from "@/lib/api/client";
import { requestComposerFocus } from "@/lib/composer-focus";
import { memberKeys } from "@/lib/queries/members";
import { adoptConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

interface DirectWith {
  open: (memberId: string) => void;
  // The conversation is being looked for or created right now.
  busy: boolean;
}

// The way to the direct message with one member, whether it exists already or not. `onOpened` runs once it is on
// screen, and only while whoever asked for it is still there: whoever has closed the card stays where they are.
export function useDirectWith(space: Space, onOpened: () => void): DirectWith {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/direct-conversations", {
    meta: { errorToast: messages.switcher.directFailed },
    // The conversation's view looks for it in the person's list: the response carries it.
    onSuccess: (conversation) => adoptConversation(queryClient, space.id, conversation),
    // Usually the person is no longer active by now.
    onError: () => void queryClient.invalidateQueries({ queryKey: memberKeys.detailsOf(space.id) }),
  });
  return {
    open: (memberId) => {
      if (mutation.isPending) {
        return;
      }
      mutation.mutate(
        { params: { path: { spaceId: space.id } }, body: { memberIds: [memberId] } },
        {
          onSuccess: async ({ id }) => {
            requestComposerFocus(id);
            await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId: id } });
            onOpened();
          },
        },
      );
    },
    busy: mutation.isPending,
  };
}
