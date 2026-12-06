import { useState } from "react";
import { requestNotificationAccess } from "@/lib/browser-notifications";
import { useNotificationStore } from "@/lib/notification-store";
import type { NotificationAccess, PushState } from "@/lib/notifications";

interface NotificationAccessState {
  access: NotificationAccess;
  push: PushState;
  // Die Referenz des Servers zu einer gescheiterten Anmeldung für Web Push; leer, wenn es keine gibt.
  pushReference: string;
  // Versucht die Anmeldung für Web Push noch einmal; null, wo es nichts zu versuchen gibt.
  retryPush: (() => void) | null;
  // Der Browser fragt die Person gerade.
  asking: boolean;
  // Bittet den Browser um die Erlaubnis; `answered` erfährt, was die Person entschieden hat.
  allow: (answered?: (access: NotificationAccess) => void) => void;
}

// Die Erlaubnis dieses Browsers und der Weg, um sie zu bitten. Der Browser fragt nur auf einen Klick hin und nur einmal.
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
