import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { APP_BADGE_PACE_MS, APP_BADGE_PAGE } from "@/constants/chat";
import { $api, api } from "@/lib/api/client";
import { BADGE_KINDS } from "@/lib/notifications";

export const notificationQueries = {
  // The server's public key for Web Push; it changes only with the environment.
  pushConfiguration: () =>
    queryOptions({ ...$api.queryOptions("get", "/api/v1/push-configuration"), staleTime: Number.POSITIVE_INFINITY }),
  // The unread direct messages and mentions across all Spaces: what the app's icon counts (badgeCount). The window is
  // often in the background when it asks; there a retry would pause until it is in front again. So one attempt: the
  // next change asks anew.
  badge: () =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/notifications", {
        params: { query: { limit: APP_BADGE_PAGE, kind: [...BADGE_KINDS] } },
      }),
      retry: false,
      networkMode: "always",
    }),
};

let badgeReload: ReturnType<typeof setTimeout> | null = null;

// Asks for the number on the app's icon again, once for everything that arrives until then: a busy direct message
// would otherwise ask on every message, and the list shares its rate limit with the texts of notifications. Only the
// installed app has an active query for it (use-app-badge.ts); everywhere else the reload fetches nothing.
export function reloadBadgeSoon(queryClient: QueryClient): void {
  if (badgeReload !== null) {
    return;
  }
  badgeReload = setTimeout(() => {
    badgeReload = null;
    void queryClient.invalidateQueries({ queryKey: notificationQueries.badge().queryKey, exact: true });
  }, APP_BADGE_PACE_MS);
}

// What a notification shows, as the server writes it for this person (title and text), asked at the moment it is shown
// (src/lib/desktop-notifier.ts; the service worker asks the same itself).
export async function readNotificationText(spaceId: string, messageId: string) {
  const { data } = await api.GET("/api/v1/spaces/{spaceId}/notifications/{messageId}", {
    params: { path: { spaceId, messageId } },
  });
  return data;
}
