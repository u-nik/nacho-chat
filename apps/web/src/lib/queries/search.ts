import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { SearchRequest } from "@/lib/search";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const SEARCH_PATH = "/api/v1/spaces/{spaceId}/messages" satisfies keyof paths;

export const searchQueries = {
  // Die Treffer einer Suche im Space, die jüngste Nachricht zuerst, über die Seiten der API. Events halten sie nicht aktuell: Wer dieselbe Suche später wieder öffnet, fragt neu.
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
