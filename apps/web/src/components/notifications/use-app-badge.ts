import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useInstallWay } from "@/components/account/use-install-way";
import { APP_BADGE_PACE_MS } from "@/constants/chat";
import { appBadgeSupported, showAppBadge } from "@/lib/browser-notifications";
import { badgeCount } from "@/lib/notifications";
import { notificationQueries } from "@/lib/queries/notifications";
import { unreadQueries } from "@/lib/queries/unread";
import type { NotificationRef } from "@/types";

const selectCount = (list: { items: readonly NotificationRef[] }) => badgeCount(list.items);

// The number on the app's icon: the unread direct messages and mentions across all Spaces (docs/specification.md 3.16).
// Only the installed app keeps it: a tab would ask the server for nothing that anybody sees. Whenever the counters
// change, something has been read or has arrived, and the app asks for the number again, at most once per interval; a
// new notification brings it at once (src/lib/realtime/cache.ts).
export function useAppBadge(): void {
  const queryClient = useQueryClient();
  const installed = useInstallWay() === "installed";
  const shown = installed && appBadgeSupported();
  // Read only: the Space rail keeps the counters.
  const counts = useQuery({ ...unreadQueries.counts(), enabled: false }).data;
  const { data: count } = useQuery({ ...notificationQueries.badge(), enabled: shown, select: selectCount });
  const seen = useRef(counts);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (counts === seen.current) {
      return;
    }
    seen.current = counts;
    if (!shown || timer.current !== null) {
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      void queryClient.invalidateQueries({ queryKey: notificationQueries.badge().queryKey, exact: true });
    }, APP_BADGE_PACE_MS);
  }, [counts, shown, queryClient]);

  useEffect(() => {
    if (shown && count !== undefined) {
      void showAppBadge(count);
    }
  }, [shown, count]);
}
