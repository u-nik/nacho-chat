import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const commandQueries = {
  // The Space's slash commands with invocation and description in the account's language: the built-in ones, then
  // the Space's own (3.10). `commands.changed` reloads it.
  list: (spaceId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/commands", { params: { path: { spaceId } } }),
      staleTime: 5 * 60 * 1000,
    }),
};
