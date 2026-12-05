import { queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

// So viele Treffer zeigt eine Auswahlliste; wer mehr braucht, tippt weiter.
const MEMBER_SEARCH_SIZE = 8;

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
  // Die ersten Mitglieder, deren Name `query` enthält: für Auswahllisten, die nicht blättern.
  search: (spaceId: string, query: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", {
        params: { path: { spaceId }, query: { query, limit: MEMBER_SEARCH_SIZE } },
      }),
      staleTime: 30 * 1000,
    }),
};

export const memberKeys = {
  // Die Mitgliederlisten aller Spaces: Der Name aus dem Profil erscheint in jeder.
  lists: () => ["get", "/api/v1/spaces/{spaceId}/members" satisfies keyof paths] as const,
};
