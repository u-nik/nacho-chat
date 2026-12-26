import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const domainQueries = {
  // The domains whose addresses may join the Space (docs/specification.md 3.34), for its owners. Few enough for one page.
  list: (spaceId: string) =>
    queryOptions($api.queryOptions("get", "/api/v1/spaces/{spaceId}/domains", { params: { path: { spaceId } } })),
};
