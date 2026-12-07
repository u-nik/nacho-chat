import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const notificationQueries = {
  // The server's public key for Web Push; it changes only with the environment.
  pushConfiguration: () =>
    queryOptions({ ...$api.queryOptions("get", "/api/v1/push-configuration"), staleTime: Number.POSITIVE_INFINITY }),
  // What the notification for a message shows. The text holds for the moment: it is fetched every time and not kept.
  // The request comes from a tab nobody is sitting in front of: there every retry pauses until the tab is in front
  // again, and a fetch without network would not even start. So one attempt, immediately; whatever fails, the page
  // reports in general terms.
  detail: (spaceId: string, messageId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/notifications/{messageId}", {
        params: { path: { spaceId, messageId } },
      }),
      staleTime: 0,
      gcTime: 0,
      retry: false,
      networkMode: "always",
    }),
};
