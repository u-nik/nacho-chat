import { type InfiniteData, type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import { replaceListItem } from "@/lib/lists";
import type { PlatformSpaceDetail, PlatformSpaceList } from "@/types";
import { adoptCancellingRead } from "./changes";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const SPACES_PATH = "/api/v1/admin/spaces";
const SPACE_PATH = "/api/v1/admin/spaces/{spaceId}";
const RECORDED = "platform-space";

// What a platform admin sees of the installation (docs/specification.md 3.37). No event tells of it: a view shows what
// the server said when it opened.
export const administrationQueries = {
  // The Spaces whose name or address contains `query`; "" for all of them.
  spaces: (query: string) => {
    const search = query === "" ? {} : { query };
    return cursorQueryOptions(
      $api.queryOptions("get", SPACES_PATH, { params: { query: search } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(SPACES_PATH, {
          params: { query: { ...search, ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    );
  },
  // Every answer is recorded as a look at the Space. The page therefore asks once each time it opens, and keeps nothing
  // for the next time; nothing asks ahead or again on its own (isRecorded). The key is one of its own: what reloads
  // whatever the cache holds of a Space the person belongs to goes by the path of the route.
  space: (spaceId: string) =>
    queryOptions({
      queryKey: [RECORDED, spaceId] as const,
      queryFn: async ({ signal }) => {
        const { data } = await api.GET(SPACE_PATH, { params: { path: { spaceId } }, signal });
        if (data === undefined) {
          throw clientError("unknown", "Response without body");
        }
        return data;
      },
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 0,
      retry: false,
    }),
};

// Whether the server records each answer to a query as something the person looked at.
export function isRecorded(queryKey: QueryKey): boolean {
  return queryKey[0] === RECORDED;
}

// The answer of an action is what the page and the lists show from then on. A page that has gone meanwhile leaves nothing
// behind: the next one asks.
export function adoptPlatformSpace(queryClient: QueryClient, detail: PlatformSpaceDetail): void {
  const { queryKey } = administrationQueries.space(detail.space.id);
  if (queryClient.getQueryState(queryKey) !== undefined) {
    void adoptCancellingRead(queryClient, queryKey, detail);
  }
  queryClient.setQueriesData<InfiniteData<PlatformSpaceList, string | null>>(
    { queryKey: ["get", SPACES_PATH] },
    (list) => replaceListItem(list, detail.space),
  );
}
