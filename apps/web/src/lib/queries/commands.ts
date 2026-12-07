import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const commandQueries = {
  // The Space's slash commands with invocation and description in the account's language. The list comes from the
  // server so that a Space's own commands can appear later without a change to the client.
  list: (spaceId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/commands", { params: { path: { spaceId } } }),
      staleTime: 5 * 60 * 1000,
    }),
};
