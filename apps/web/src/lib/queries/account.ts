import { queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { cursorQuery, cursorQueryOptions } from "./cursor";

export const accountQueries = {
  current: () => queryOptions($api.queryOptions("get", "/api/v1/account")),
  invitations: () =>
    cursorQueryOptions($api.queryOptions("get", "/api/v1/account/invitations").queryKey, async (cursor, signal) => {
      const { data } = await api.GET("/api/v1/account/invitations", { params: { query: cursorQuery(cursor) }, signal });
      return data;
    }),
};
