import { queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { collectPages } from "@/lib/lists";
import type { CustomEmojiList } from "@/types";
import { cursorQuery } from "./cursor";

const EMOJI_PATH = "/api/v1/spaces/{spaceId}/emoji" satisfies keyof paths;

// A Space has at most `customEmojiPerSpace` emoji (3.28): the picker, the list after `:` and the settings hold all of
// them, as one list.
export async function fetchCustomEmoji(spaceId: string, signal?: AbortSignal): Promise<CustomEmojiList> {
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET(EMOJI_PATH, {
      params: { path: { spaceId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
      ...(signal === undefined ? {} : { signal }),
    });
    if (data === undefined) {
      throw clientError("unknown", "Response without body");
    }
    return data;
  });
  return { items, nextCursor: null };
}

export const customEmojiQueries = {
  list: (spaceId: string) =>
    queryOptions({
      queryKey: $api.queryOptions("get", EMOJI_PATH, { params: { path: { spaceId } } }).queryKey,
      queryFn: ({ signal }) => fetchCustomEmoji(spaceId, signal),
    }),
};
