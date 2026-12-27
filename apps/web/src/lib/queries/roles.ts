import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { SpaceRoleList } from "@/types";

export const ROLES_PATH = "/api/v1/spaces/{spaceId}/roles" satisfies keyof paths;
export const ROLE_PATH = "/api/v1/spaces/{spaceId}/roles/{roleId}" satisfies keyof paths;

export const roleQueries = {
  // The roles every Space has, with what they allow in this one, and its own: at most `rolesPerSpace`, so the list is
  // there as a whole. A guest does not see it (3.3).
  list: (spaceId: string) => queryOptions($api.queryOptions("get", ROLES_PATH, { params: { path: { spaceId } } })),
};

// The roles as the server has them now, with how many people have each: for a confirmation that says whom it affects. It
// is not retried: whoever clicked waits for the answer.
export function fetchRoles(queryClient: QueryClient, spaceId: string): Promise<SpaceRoleList> {
  return queryClient.fetchQuery({
    ...roleQueries.list(spaceId),
    staleTime: 0,
    retry: false,
    networkMode: "always",
  });
}
