import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

export const memberQueries = {
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET("/api/v1/spaces/{spaceId}/members", {
          params: { path: { spaceId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
};

export const memberKeys = {
  // Die Mitgliederlisten aller Spaces: Der Name aus dem Profil erscheint in jeder.
  lists: () => ["get", "/api/v1/spaces/{spaceId}/members" satisfies keyof paths] as const,
};
