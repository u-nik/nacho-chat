import type { QueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import type { RetentionCount } from "@/types";

// How many messages a period would delete now (specification 3.35), asked anew each time: in the channels or the direct
// messages that follow the Space, or in one channel.
export function countDueInSpace(
  queryClient: QueryClient,
  spaceId: string,
  of: "channels" | "directMessages",
  days: number,
): Promise<RetentionCount> {
  const count = $api.queryOptions("get", "/api/v1/spaces/{spaceId}/retention/due", {
    params: { path: { spaceId }, query: { of, days } },
  });
  return queryClient.fetchQuery({ ...count, staleTime: 0, gcTime: 0 });
}

export function countDueInChannel(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  days: number,
): Promise<RetentionCount> {
  const count = $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/retention/due", {
    params: { path: { spaceId, conversationId }, query: { days } },
  });
  return queryClient.fetchQuery({ ...count, staleTime: 0, gcTime: 0 });
}
