import { queryOptions } from "@tanstack/react-query";
import { APP_BADGE_PAGE } from "@/constants/chat";
import { $api } from "@/lib/api/client";

export const notificationQueries = {
  // The server's public key for Web Push; it changes only with the environment.
  pushConfiguration: () =>
    queryOptions({ ...$api.queryOptions("get", "/api/v1/push-configuration"), staleTime: Number.POSITIVE_INFINITY }),
  // The newest unread notifications across all Spaces: what the app's icon counts (badgeCount).
  badge: () =>
    queryOptions($api.queryOptions("get", "/api/v1/notifications", { params: { query: { limit: APP_BADGE_PAGE } } })),
};
