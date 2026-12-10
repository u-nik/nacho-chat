import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useInstallWay } from "@/components/account/use-install-way";
import { appBadgeSupported, showAppBadge } from "@/lib/browser-notifications";
import { nothingUnread } from "@/lib/conversations";
import { badgeCount } from "@/lib/notifications";
import { notificationQueries, reloadBadgeSoon } from "@/lib/queries/notifications";
import { unreadQueries } from "@/lib/queries/unread";
import type { NotificationRef } from "@/types";

const selectCount = (list: { items: readonly NotificationRef[] }) => badgeCount(list.items);

// The number on the app's icon: the unread direct messages and mentions across all Spaces (docs/specification.md 3.16).
// The installed app keeps it: whenever the counters change, something has been read or has arrived, and it asks for the
// number again, at most once per interval (reloadBadgeSoon; a new notification asks there too). A tab in the browser
// asks for nothing; it only clears what the service worker may have set after a push, once nothing is unread anywhere.
export function useAppBadge(): void {
  const queryClient = useQueryClient();
  const supported = appBadgeSupported();
  const installed = useInstallWay() === "installed" && supported;
  // Read only: the Space rail keeps the counters.
  const counts = useQuery({ ...unreadQueries.counts(), enabled: false }).data;
  const cleared = supported && nothingUnread(counts);
  const { data: count, dataUpdatedAt } = useQuery({
    ...notificationQueries.badge(),
    enabled: installed,
    select: selectCount,
  });

  useEffect(() => {
    if (installed && counts !== undefined) {
      reloadBadgeSoon(queryClient);
    }
  }, [installed, counts, queryClient]);

  // Every answer counts, even with the same number: when another account appears at the device, the service worker
  // takes away a number it set (public/sw.js), and it may do so only after this window has set the new one.
  useEffect(() => {
    if (installed && count !== undefined && dataUpdatedAt > 0) {
      void showAppBadge(count);
    }
  }, [installed, count, dataUpdatedAt]);

  useEffect(() => {
    if (!installed && cleared) {
      void showAppBadge(0);
    }
  }, [installed, cleared]);
}
