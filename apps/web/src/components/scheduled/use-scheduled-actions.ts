import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { withoutScheduled, withScheduled } from "@/lib/scheduling";
import { useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";

export const SCHEDULED_MESSAGE_PATH = "/api/v1/spaces/{spaceId}/scheduled-messages/{scheduledMessageId}";

interface ScheduledActions {
  sendNow: (message: ScheduledMessage) => void;
  remove: (message: ScheduledMessage) => void;
  // A change to one of the messages is on its way, or the list is reloading after it: every row waits, the dialogs'
  // changes included.
  busy: boolean;
}

// Sending now and deleting, on the rows of the "Scheduled" view. The response is in the list at once; the list then
// reloads, and until it has, the rows take no further action. After an error, the list shows the server's state.
export function useScheduledActions(space: Space): ScheduledActions {
  const messages = useMessages();
  const texts = messages.scheduled;
  const queryClient = useQueryClient();
  const listKey = scheduledQueries.list(space.id).queryKey;
  const reload = () => queryClient.invalidateQueries({ queryKey: listKey, exact: true });

  // A time that has already come means now: the server sends the message right away.
  const sending = $api.useMutation("patch", SCHEDULED_MESSAGE_PATH, {
    meta: { errorToast: texts.sendNowFailed },
    onSuccess: (message) => {
      queryClient.setQueryData(listKey, (list) => withScheduled(list, message));
      toast.success(texts.sending, { testId: "toast-scheduled-sending" });
    },
    onSettled: reload,
  });

  const removal = $api.useMutation("delete", SCHEDULED_MESSAGE_PATH, {
    meta: { errorToast: texts.deleteFailed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(listKey, (list) => withoutScheduled(list, variables.params.path.scheduledMessageId));
      toast.success(texts.deleted, { testId: "toast-scheduled-deleted" });
    },
    onSettled: reload,
  });

  const changing = useIsMutating({ mutationKey: ["patch", SCHEDULED_MESSAGE_PATH] });
  const deleting = useIsMutating({ mutationKey: ["delete", SCHEDULED_MESSAGE_PATH] });
  const busy = changing + deleting > 0;

  return {
    sendNow: (message) => {
      if (busy) {
        return;
      }
      sending.mutate({
        params: {
          path: { spaceId: space.id, scheduledMessageId: message.id },
          header: { "If-Match": message.etag },
        },
        // Any time in the past means now. The device's clock may run ahead; when the message was scheduled is the
        // server's own time and always past.
        body: { sendAt: message.createdAt },
      });
    },
    remove: async (message) => {
      if (busy) {
        return;
      }
      const { title, text, confirm } = texts.confirmDelete;
      if (await alert({ title, description: text, confirm, tone: "danger" })) {
        removal.mutate({ params: { path: { spaceId: space.id, scheduledMessageId: message.id } } });
      }
    },
    busy,
  };
}
