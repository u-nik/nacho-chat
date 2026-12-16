import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import { collectPages } from "@/lib/lists";
import { spaceBySlug } from "@/lib/spaces";
import type { Space, SpaceList } from "@/types";
import { cursorQuery } from "./cursor";

// The Space rail, navigation and start page need all of the account's Spaces; the cache therefore holds the whole list,
// not its pages. Startup brings its first page.
export async function fetchSpaces(signal?: AbortSignal, firstPage?: SpaceList): Promise<SpaceList> {
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET("/api/v1/spaces", {
      params: { query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
      ...(signal === undefined ? {} : { signal }),
    });
    if (data === undefined) {
      throw clientError("unknown", "Response without body");
    }
    return data;
  }, firstPage);
  return { items, nextCursor: null };
}

export const spaceQueries = {
  list: () =>
    queryOptions({
      queryKey: $api.queryOptions("get", "/api/v1/spaces").queryKey,
      queryFn: ({ signal }) => fetchSpaces(signal),
    }),
  detail: (spaceId: string) =>
    queryOptions($api.queryOptions("get", "/api/v1/spaces/{spaceId}", { params: { path: { spaceId } } })),
};

// The ID under which the person appears in the Space; null as long as the list of Spaces does not know the Space.
export function ownMemberIdIn(queryClient: QueryClient, spaceId: string): string | null {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  return spaces?.items.find((space) => space.id === spaceId)?.membership.memberId ?? null;
}

// The person's role in a Space, as the list of their Spaces has it; null without the list or the membership.
export function ownRoleIn(queryClient: QueryClient, spaceId: string): Space["membership"]["role"] | null {
  const spaces = queryClient.getQueryData(spaceQueries.list().queryKey);
  return spaces?.items.find((space) => space.id === spaceId)?.membership.role ?? null;
}

// For loaders: the Space for the route's slug, the same way as `useActiveSpace`, only without React.
export async function loadSpaceBySlug(queryClient: QueryClient, slug: string): Promise<Space | null> {
  const spaces = await queryClient.ensureQueryData(spaceQueries.list());
  return spaceBySlug(spaces.items, slug);
}
