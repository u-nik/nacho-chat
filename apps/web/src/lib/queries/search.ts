import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { SearchRequest } from "@/lib/search";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const SEARCH_PATH = "/api/v1/spaces/{spaceId}/messages" satisfies keyof paths;

export const searchQueries = {
  // The matches of a search in the Space, in the order it asks for, across the API's pages. Events do not keep them
  // current: whoever opens the same search again later asks anew.
  results: (spaceId: string, request: SearchRequest) =>
    cursorQueryOptions(
      $api.queryOptions("get", SEARCH_PATH, { params: { path: { spaceId }, query: request } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(SEARCH_PATH, {
          params: { path: { spaceId }, query: { ...request, ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    ),
};
