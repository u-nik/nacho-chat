import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import { collectPages } from "@/lib/lists";
import { spaceBySlug } from "@/lib/spaces";
import type { Space, SpaceList } from "@/types";
import { cursorQuery } from "./cursor";

// Leiste, Navigation und Startseite brauchen alle Spaces des Accounts; der Cache hält deshalb die ganze Liste, nicht ihre Seiten. Der Start bringt ihre erste Seite mit.
export async function fetchSpaces(signal?: AbortSignal, firstPage?: SpaceList): Promise<SpaceList> {
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET("/api/v1/spaces", {
      params: { query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
      ...(signal === undefined ? {} : { signal }),
    });
    if (data === undefined) {
      throw clientError("unknown", "Antwort ohne Körper");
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

// Für Loader: der Space zum Slug der Route, auf demselben Weg wie `useActiveSpace`, nur ohne React.
export async function loadSpaceBySlug(queryClient: QueryClient, slug: string): Promise<Space | null> {
  const spaces = await queryClient.ensureQueryData(spaceQueries.list());
  return spaceBySlug(spaces.items, slug);
}
