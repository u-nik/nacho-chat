import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { conversationQueries } from "@/lib/queries/conversations";
import { applyNotificationLevel } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Conversation, NotificationLevel, Space } from "@/types";

interface NotificationLevelChoice {
  // null: the person does not belong to the conversation and has nothing to choose there.
  level: NotificationLevel | null;
  choose: (level: NotificationLevel) => void;
  pending: boolean;
}

// What a conversation notifies the person about: the choice belongs to their membership and applies on all devices.
export function useNotificationLevel(space: Space, conversation: Conversation): NotificationLevelChoice {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const level = conversation.membership?.notificationLevel ?? null;
  const { mutate, isPending } = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/notification-level",
    {
      meta: { errorToast: messages.notify.level.failed },
      onSuccess: (saved, variables) => {
        const { spaceId, conversationId } = variables.params.path;
        applyNotificationLevel(queryClient, spaceId, conversationId, saved.level);
      },
      onError: (_error, variables) =>
        void queryClient.invalidateQueries({
          queryKey: conversationQueries.list(variables.params.path.spaceId).queryKey,
          exact: true,
        }),
    },
  );
  return {
    level,
    choose: (next) => {
      if (next !== level && !isPending) {
        mutate({ params: { path: { spaceId: space.id, conversationId: conversation.id } }, body: { level: next } });
      }
    },
    pending: isPending,
  };
}
