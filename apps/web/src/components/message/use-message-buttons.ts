import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { messageQueries } from "@/lib/queries/messages";
import { applyMessage } from "@/lib/queries/sync";
import { threadQueries } from "@/lib/queries/threads";
import { useMessages } from "@/messages";
import type { Message } from "@/types";

const CHOICE_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/choices";

// Choosing a button of a message. Nothing is shown before the server answers: the first choice decides, so the answer is
// what is true. The message from the answer goes into the cache at once; the event for it then changes nothing more.
export function useMessageButtons(spaceId: string, message: Message) {
  const texts = useMessages();
  const queryClient = useQueryClient();

  // After an error, the message has usually changed meanwhile (somebody chose first, the buttons expired): whatever shows
  // it reloads.
  const reload = () => {
    const { conversationId, threadRootId } = message;
    const stale = [
      messageQueries.history(spaceId, conversationId).queryKey,
      threadQueries.detail(spaceId, conversationId, message.id).queryKey,
      ...(threadRootId === null
        ? []
        : [
            threadQueries.replies(spaceId, conversationId, threadRootId).queryKey,
            threadQueries.detail(spaceId, conversationId, threadRootId).queryKey,
          ]),
    ];
    for (const queryKey of stale) {
      void queryClient.invalidateQueries({ queryKey, exact: true });
    }
  };

  const { mutate, isPending, variables } = $api.useMutation("post", CHOICE_PATH, {
    meta: { errorToast: texts.messageButtons.chooseFailed },
    onSuccess: (chosen) => applyMessage(queryClient, spaceId, chosen, false),
    onError: reload,
  });

  return {
    // The button whose choice is on its way; null while none is.
    choosing: isPending ? (variables?.body.buttonId ?? null) : null,
    choose: (buttonId: string) => {
      if (isPending) {
        return;
      }
      mutate({
        params: { path: { spaceId, conversationId: message.conversationId, messageId: message.id } },
        body: { buttonId },
      });
    },
  };
}
