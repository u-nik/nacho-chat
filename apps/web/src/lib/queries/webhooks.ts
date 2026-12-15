import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const webhookQueries = {
  // The webhooks of a channel, without their addresses, for whoever may manage bots (3.23). No event tells other
  // browsers about a webhook, and archiving the channel or taking its bot out changes whether it posts: the list loads
  // again whenever the dialog opens.
  list: (spaceId: string, conversationId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/webhooks", {
        params: { path: { spaceId, conversationId } },
      }),
      staleTime: 0,
    }),
};
