import { queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { cursorQuery, cursorQueryOptions } from "./cursor";

export const invitationQueries = {
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/invitations", { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET("/api/v1/spaces/{spaceId}/invitations", {
          params: { path: { spaceId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
  preview: (token: string) =>
    queryOptions($api.queryOptions("get", "/api/v1/invitations/{token}", { params: { path: { token } } })),
};
