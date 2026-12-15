import { queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const BOTS_PATH = "/api/v1/spaces/{spaceId}/bots";

export const botQueries = {
  // The bots of a Space, for whoever may manage them (3.22).
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", BOTS_PATH, { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(BOTS_PATH, {
          params: { path: { spaceId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
  // The tokens of a bot that are not revoked, without their secret.
  tokens: (spaceId: string, botId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/bots/{botId}/tokens", {
        params: { path: { spaceId, botId } },
      }),
    ),
};

export const botKeys = {
  // The list of a Space's bots. The tokens of each bot have keys of their own (`botQueries.tokens`), which this does
  // not cover: no event tells other browsers about a token, and a revoked one that is still listed answers not_found.
  ofSpace: (spaceId: string) => ["get", BOTS_PATH, { params: { path: { spaceId } } }] as const,
};
