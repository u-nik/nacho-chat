import { queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { cursorQuery, cursorQueryOptions } from "./cursor";

// So viele Treffer zeigt eine Auswahlliste; wer mehr braucht, tippt weiter.
const MEMBER_SEARCH_SIZE = 8;

export const memberQueries = {
  // Die ganze Liste in den größten Seiten: Die Auswahlen lesen sie bis zum Ende, und jede Seite zählt bei der Bremse des Servers.
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET("/api/v1/spaces/{spaceId}/members", {
          params: { path: { spaceId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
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

const MEMBERS_PATH = "/api/v1/spaces/{spaceId}/members" satisfies keyof paths;

export const memberKeys = {
  // Die Mitgliederlisten aller Spaces: Der Name aus dem Profil erscheint in jeder.
  lists: () => ["get", MEMBERS_PATH] as const,
  // Alles, was aus den Mitgliedern eines Space geladen ist: die Liste und jede Suche darin.
  ofSpace: (spaceId: string) => ["get", MEMBERS_PATH, { params: { path: { spaceId } } }] as const,
};
