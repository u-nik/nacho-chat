import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const webhookQueries = {
  // The webhooks of a channel, without their addresses, for whoever may manage bots (3.23). No event tells other
  // browsers about a webhook: the list loads when the dialog opens.
  list: (spaceId: string, conversationId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/webhooks", {
        params: { path: { spaceId, conversationId } },
      }),
    ),
};
