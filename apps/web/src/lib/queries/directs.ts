import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { isChannel } from "@/lib/conversations";
import { withLastMessage } from "@/lib/directs";
import { collectPages } from "@/lib/lists";
import type { Conversation, DirectConversationList, Message } from "@/types";
import { reloadAfterFetch, writeKeepingStale } from "./changes";
import { cursorQuery } from "./cursor";

const DIRECTS_PATH = "/api/v1/spaces/{spaceId}/direct-conversations" satisfies keyof paths;

// Whom to find, what is unread and in which order it all stands takes every direct message at once: like the person's
// conversations, whose names and counters it joins (directs.ts), the list is loaded to its end.
async function fetchDirects(spaceId: string, signal: AbortSignal): Promise<DirectConversationList> {
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET(DIRECTS_PATH, {
      params: { path: { spaceId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
      signal,
    });
    if (data === undefined) {
      throw clientError("unknown", "Response without body");
    }
    return data;
  });
  // A message deleted between two pages moves its conversation back: it then comes once more, as it is now.
  return { items: [...new Map(items.map((entry) => [entry.conversationId, entry])).values()], nextCursor: null };
}

export const directQueries = {
  // The person's direct messages in the Space with what was said last in each. Events keep it current (applyDirect).
  list: (spaceId: string) =>
    queryOptions({
      queryKey: $api.queryOptions("get", DIRECTS_PATH, { params: { path: { spaceId } } }).queryKey,
      queryFn: ({ signal }) => fetchDirects(spaceId, signal),
    }),
};

export const directKeys = {
  lists: () => ["get", DIRECTS_PATH] as const,
};

// A message of the history of a conversation, with its place there as `seq`, is new, edited or deleted. `conversation`:
// the conversation as far as the person's list knows it.
export function applyDirect(
  queryClient: QueryClient,
  spaceId: string,
  message: Message,
  conversation: Conversation | undefined,
): void {
  if (conversation !== undefined && isChannel(conversation)) {
    return;
  }
  const { queryKey } = directQueries.list(spaceId);
  const listed = queryClient.getQueryData(queryKey);
  const { list, reload } =
    listed === undefined
      ? { list: listed, reload: false }
      : withLastMessage(listed, message, conversation !== undefined);
  if (list !== listed) {
    writeKeepingStale(queryClient, queryKey, () => queryClient.setQueryData(queryKey, list));
  }
  // What loads right now may be from before the message.
  reloadAfterFetch(queryClient, queryKey);
  if (reload) {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
}

// The person belongs to other conversations than before.
export function directsChanged(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: directQueries.list(spaceId).queryKey, exact: true });
}
