import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const notificationQueries = {
  // The server's public key for Web Push; it changes only with the environment.
  pushConfiguration: () =>
    queryOptions({ ...$api.queryOptions("get", "/api/v1/push-configuration"), staleTime: Number.POSITIVE_INFINITY }),
};
