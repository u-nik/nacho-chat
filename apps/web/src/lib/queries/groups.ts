import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { collectPages } from "@/lib/lists";
import type { GroupList } from "@/types";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const GROUPS_PATH = "/api/v1/spaces/{spaceId}/groups" satisfies keyof paths;
const GROUP_MEMBERS_PATH = "/api/v1/spaces/{spaceId}/groups/{groupId}/members" satisfies keyof paths;

// What a mention shows of a group's members on hover and focus: the first of them, whoever wants all opens the group.
export const GROUP_PREVIEW_SIZE = 10;

// A Space has at most `groupsPerSpace` groups: the `@` list and the Groups page hold all of them, as one list.
export async function fetchGroups(spaceId: string, signal?: AbortSignal): Promise<GroupList> {
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET(GROUPS_PATH, {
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

export const groupQueries = {
  list: (spaceId: string) =>
    queryOptions({
      queryKey: $api.queryOptions("get", GROUPS_PATH, { params: { path: { spaceId } } }).queryKey,
      queryFn: ({ signal }) => fetchGroups(spaceId, signal),
    }),
  // A group's members by name, page by page.
  members: (spaceId: string, groupId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", GROUP_MEMBERS_PATH, { params: { path: { spaceId, groupId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(GROUP_MEMBERS_PATH, {
          params: { path: { spaceId, groupId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
  // The first members, for the card of a mention. A mention that scrolls back into view does not ask again each time.
  preview: (spaceId: string, groupId: string) =>
    queryOptions({
      ...$api.queryOptions("get", GROUP_MEMBERS_PATH, {
        params: { path: { spaceId, groupId }, query: { limit: GROUP_PREVIEW_SIZE } },
      }),
      staleTime: 30 * 1000,
    }),
};

export const groupKeys = {
  // The members of every group of the Space, every page and every preview.
  members: (spaceId: string) => ["get", GROUP_MEMBERS_PATH, { params: { path: { spaceId } } }] as const,
  // The members of one group.
  membersOf: (spaceId: string, groupId: string) =>
    ["get", GROUP_MEMBERS_PATH, { params: { path: { spaceId, groupId } } }] as const,
};

// Writes the response of the person's own change into the list of groups. A write by hand removes the list's "outdated"
// mark, on which counting a new message relies (applyMessage): if a reload is still pending, the mark stays.
export function writeGroupList(
  queryClient: QueryClient,
  spaceId: string,
  change: (list: GroupList | undefined) => GroupList | undefined,
): void {
  const queryKey = groupQueries.list(spaceId).queryKey;
  const outdated = queryClient.getQueryState(queryKey)?.isInvalidated ?? false;
  queryClient.setQueryData(queryKey, change);
  if (outdated) {
    void queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
  }
}
