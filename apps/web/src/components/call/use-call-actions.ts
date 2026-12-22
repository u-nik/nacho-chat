import { useQueryClient } from "@tanstack/react-query";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { joinCall } from "@/lib/call-session";
import { reportMutationError } from "@/lib/queries/client";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

export interface CallActions {
  starting: boolean;
  // Starts a call in the conversation and joins it; while one runs there, joins that one.
  start: (conversation: Conversation) => void;
  join: (conversation: Conversation, callId: string) => void;
}

export function useCallActions(space: Space): CallActions {
  const texts = useMessages().call;
  const queryClient = useQueryClient();
  const nameOf = useConversationName(space);
  const join = (conversation: Conversation, callId: string) => {
    joinCall({
      spaceId: space.id,
      slug: space.slug,
      conversationId: conversation.id,
      callId,
      title: nameOf(conversation),
    }).catch((error: unknown) => {
      reportMutationError(texts.joinFailed, error);
      // The call ended in the meantime, or the person may no longer: the conversation shows what is now.
      if (hasErrorCode(error, "call_ended") || hasErrorCode(error, "not_found")) {
        reloadConversation(queryClient, space.id, conversation.id).catch(() => {});
      }
    });
  };
  const start = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/calls", {
    meta: { errorToast: texts.startFailed },
  });
  return {
    starting: start.isPending,
    start: (conversation) =>
      start.mutate(
        { params: { path: { spaceId: space.id, conversationId: conversation.id } } },
        {
          onSuccess: (call) => {
            join(conversation, call.id);
            reloadConversation(queryClient, space.id, conversation.id).catch(() => {});
          },
        },
      ),
    join,
  };
}
