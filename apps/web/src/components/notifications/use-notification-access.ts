import { useState } from "react";
import { requestNotificationAccess } from "@/lib/browser-notifications";
import { useNotificationStore } from "@/lib/notification-store";
import type { NotificationAccess, PushState } from "@/lib/notifications";

interface NotificationAccessState {
  access: NotificationAccess;
  push: PushState;
  // The server's reference for a failed Web Push registration; empty if there is none.
  pushReference: string;
  // Tries the Web Push registration once more; null where there is nothing to try.
  retryPush: (() => void) | null;
  // The browser is asking the person right now.
  asking: boolean;
  // Asks the browser for permission; `answered` learns what the person decided.
  allow: (answered?: (access: NotificationAccess) => void) => void;
}

// This browser's permission and the way to ask for it. The browser asks only after a click and only once.
export function useNotificationAccess(): NotificationAccessState {
  const access = useNotificationStore((state) => state.access);
  const push = useNotificationStore((state) => state.push);
  const pushReference = useNotificationStore((state) => state.pushReference);
  const retry = useNotificationStore((state) => state.retryPush);
  const setAccess = useNotificationStore((state) => state.setAccess);
  const [asking, setAsking] = useState(false);
  return {
    access,
    push,
    pushReference,
    retryPush: push === "refused" || push === "failed" ? retry : null,
    asking,
    allow: (answered) => {
      if (asking) {
        return;
      }
      setAsking(true);
      void requestNotificationAccess()
        .then((next) => {
          setAccess(next);
          answered?.(next);
        })
        .finally(() => setAsking(false));
    },
  };
}
