import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import type { ChannelGroupList } from "@/types";

const LIST_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}/channel-groups" satisfies keyof paths;

export const channelGroupKeys = {
  all: () => ["channel-groups"] as const,
  list: (spaceId: string) => [...channelGroupKeys.all(), spaceId] as const,
};

export const channelGroupQueries = {
  // The person's own groups in the Space, and which sections of the sidebar they collapsed (specification 3.24). The
  // member is the person's own membership there, so the Space names the list: the event about it names only the Space.
  // null where the server does not know the routes yet (a pod of the previous release, specification section 9): that
  // is an answer, not a failure, so loading again later does not show the sidebar as failing meanwhile.
  list: (spaceId: string, memberId: string) =>
    queryOptions({
      queryKey: channelGroupKeys.list(spaceId),
      queryFn: async ({ signal }): Promise<ChannelGroupList | null> => {
        try {
          const { data } = await api.GET(LIST_PATH, { params: { path: { spaceId, memberId } }, signal });
          if (data === undefined) {
            throw clientError("unknown", "Response without body");
          }
          return data;
        } catch (error) {
          if (hasErrorCode(error, "not_found")) {
            return null;
          }
          throw error;
        }
      },
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};
