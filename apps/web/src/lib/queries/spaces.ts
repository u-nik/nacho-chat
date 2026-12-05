import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { spaceBySlug } from "@/lib/spaces";
import type { Space } from "@/types";

export const spaceQueries = {
  list: () => queryOptions($api.queryOptions("get", "/api/v1/spaces")),
  detail: (spaceId: string) =>
    queryOptions($api.queryOptions("get", "/api/v1/spaces/{spaceId}", { params: { path: { spaceId } } })),
};

// Für Loader: der Space zum Slug der Route, auf demselben Weg wie `useActiveSpace`, nur ohne React.
export async function loadSpaceBySlug(queryClient: QueryClient, slug: string): Promise<Space | null> {
  const spaces = await queryClient.ensureQueryData(spaceQueries.list());
  return spaceBySlug(spaces.items, slug);
}
