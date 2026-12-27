import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { ConversationRetentionState, PrivateChannelList } from "@/types";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const PRIVATE_CHANNELS_PATH = "/api/v1/spaces/{spaceId}/private-channels" satisfies keyof paths;

export const privateChannelQueries = {
  // The private channels an owner does not belong to, by name and without their content (specification 3.5).
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", PRIVATE_CHANNELS_PATH, { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(PRIVATE_CHANNELS_PATH, {
          params: { path: { spaceId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
};

// The period of a channel as the server answered it, in the list.
export function adoptPrivateRetention(
  queryClient: QueryClient,
  spaceId: string,
  channelId: string,
  state: ConversationRetentionState,
): void {
  queryClient.setQueryData<InfiniteData<PrivateChannelList, string | null>>(
    privateChannelQueries.list(spaceId).queryKey,
    (list) =>
      list === undefined
        ? list
        : {
            ...list,
            pages: list.pages.map((page) => ({
              ...page,
              items: page.items.map((channel) => (channel.id === channelId ? { ...channel, ...state } : channel)),
            })),
          },
  );
}
