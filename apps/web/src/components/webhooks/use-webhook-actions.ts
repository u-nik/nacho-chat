import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { webhookQueries } from "@/lib/queries/webhooks";
import { useMessages } from "@/messages";
import type { Conversation, CreatedIncomingWebhook, IncomingWebhook, Space } from "@/types";

interface WebhookActions {
  reissue: (webhook: IncomingWebhook) => void;
  revoke: (webhook: IncomingWebhook) => void;
  // While an action is running, all of them are disabled.
  busy: boolean;
}

// Replacing the address of a webhook and revoking it: both end the current address at once, so both ask first. The
// new address goes to onReissued, to be shown once.
export function useWebhookActions(
  space: Space,
  conversation: Conversation,
  onReissued: (created: CreatedIncomingWebhook) => void,
): WebhookActions {
  const messages = useMessages();
  const texts = messages.webhooks;
  const queryClient = useQueryClient();
  const listKey = webhookQueries.list(space.id, conversation.id).queryKey;
  const put = (webhook: IncomingWebhook) =>
    queryClient.setQueryData(listKey, (list) =>
      list === undefined ? list : { items: list.items.map((entry) => (entry.id === webhook.id ? webhook : entry)) },
    );
  // After an error the server's state applies: what became of the webhook, and whether the right remains.
  const reload = () => void queryClient.invalidateQueries({ queryKey: listKey });
  const path = (webhook: IncomingWebhook) => ({
    params: { path: { spaceId: space.id, conversationId: conversation.id, webhookId: webhook.id } },
  });

  const reissue = $api.useMutation(
    "post",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/webhooks/{webhookId}/addresses",
    {
      meta: { errorToast: texts.reissueFailed },
      onSuccess: (created) => {
        put(created.webhook);
        reload();
        onReissued(created);
      },
      onError: reload,
    },
  );
  const revoke = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/conversations/{conversationId}/webhooks/{webhookId}/revocation",
    {
      meta: { errorToast: texts.revokeFailed },
      onSuccess: (webhook) => {
        put(webhook);
        reload();
        toast.success(texts.revoked, { testId: "toast-webhook-revoked" });
      },
      onError: reload,
    },
  );

  return {
    reissue: async (webhook) => {
      const confirmed = await alert({
        title: texts.confirmReissue.title({ bot: webhook.bot.name }),
        description: texts.confirmReissue.text,
        confirm: texts.confirmReissue.confirm,
        tone: "danger",
      });
      if (confirmed) {
        reissue.mutate(path(webhook));
      }
    },
    revoke: async (webhook) => {
      const confirmed = await alert({
        title: texts.confirmRevoke.title({ bot: webhook.bot.name }),
        description: texts.confirmRevoke.text,
        confirm: texts.confirmRevoke.confirm,
        tone: "danger",
      });
      if (confirmed) {
        revoke.mutate(path(webhook));
      }
    },
    busy: reissue.isPending || revoke.isPending,
  };
}
