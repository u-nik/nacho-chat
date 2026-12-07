import { useQueryClient } from "@tanstack/react-query";
import { type AnyRouter, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { ACCOUNT_DELETION_MUTATION, accountQueries } from "@/lib/queries/account";
import { reloadStart } from "@/lib/queries/bootstrap";
import { forgetSession } from "@/lib/queries/session";
import { recheckBlocked, tellBlocked } from "./blocked-file";
import { applyEvent, reloadAfterInterruption } from "./cache";
import { connectRealtime } from "./connection";
import { announce } from "./notifier";
import { usePresenceStore } from "./presence-store";
import { signals } from "./signals";
import { useRealtimeStore } from "./store";
import { useTypingStore } from "./typing-store";

// Die Verbindung läuft über dieselbe Origin wie die Anwendung; der Ingress leitet /ws an realtime.
const SOCKET_PATH = "/ws";

// Der Kurzname des Space, den die Adresse zeigt; während eines Wechsels der, zu dem es geht. null, wo sie keinen zeigt.
function shownSlug(router: AnyRouter): string | null {
  const match = router.matchRoute(
    { to: "/s/$slug" },
    { fuzzy: true, includeSearch: false, pending: router.state.status === "pending" },
  );
  const slug: unknown = match === false ? null : match.slug;
  return typeof slug === "string" ? slug : null;
}

// Die einzige Stelle, an der Events gelesen werden: Der Build geht in den Store der Verbindung, das Flüchtige (wer tippt, wer da ist) in seine Stores, eine Benachrichtigung an den Browser, alles andere über `applyEvent` in den Query-Cache.
export function useRealtime(): void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const setStatus = useRealtimeStore((state) => state.setStatus);
  const setServerBuild = useRealtimeStore((state) => state.setServerBuild);

  useEffect(() => {
    const sessionEnded = () => {
      // Endet die Session, weil die Person ihren Account löscht, führt die Antwort darauf zur Seite dazu, ob sie vor oder nach dem Ende eintrifft.
      const deleting = queryClient.isMutating({ mutationKey: [...ACCOUNT_DELETION_MUTATION] }) > 0;
      if (deleting || router.latestLocation.pathname === router.buildLocation({ to: "/account-deleted" }).pathname) {
        return;
      }
      forgetSession(queryClient);
      void navigate({ to: "/signed-out", ignoreBlocker: true });
    };

    let greeted = false;

    const stop = connectRealtime(SOCKET_PATH, {
      onStatus: (status) => {
        setStatus(status);
        if (status !== "open") {
          // Ohne Verbindung erfährt der Tab nicht, wer aufhört zu tippen oder geht.
          signals.disconnected();
          useTypingStore.getState().clear();
          usePresenceStore.getState().clear();
        }
      },
      onGreeted: signals.connected,
      onEvent: (event) => {
        if (event.type === "typing") {
          useTypingStore.getState().heard(event);
          return;
        }
        if (event.type === "presence") {
          usePresenceStore.getState().heard(event.spaceId, event.members);
          return;
        }
        if (event.type === "notification.created") {
          announce(queryClient, event);
          return;
        }
        if (event.type === "file.blocked") {
          void tellBlocked(queryClient, event);
          return;
        }
        if (event.type === "message.created") {
          const { message } = event;
          useTypingStore.getState().sent(message.conversationId, message.threadRootId, message.author.id);
        }
        if (event.type === "resync") {
          void recheckBlocked(queryClient);
        }
        if (event.type === "conversations.changed" || event.type === "memberships.changed" || event.type === "resync") {
          // Der Server hat vor diesem Event neu sortiert, was die Verbindung hört.
          signals.regrouped();
        }
        if (event.type === "hello") {
          setServerBuild(event.build);
          // Erst ab dem ersten Gruß hört der Tab Events; was zwischen dem Start und ihm geschah, holt der Start einmal nach. Spätere Grüße folgen einem Abriss (onReconnected).
          if (!greeted) {
            greeted = true;
            void reloadStart(queryClient, shownSlug(router));
          }
        }
        applyEvent(queryClient, event);
      },
      onReconnected: () => {
        reloadAfterInterruption(queryClient);
        void recheckBlocked(queryClient);
      },
      onRejected: () => {
        queryClient.fetchQuery({ ...accountQueries.current(), staleTime: 0 }).catch((error: unknown) => {
          if (hasErrorCode(error, "unauthenticated")) {
            sessionEnded();
          }
        });
      },
      onSessionEnded: sessionEnded,
    });
    return () => {
      stop();
      signals.disconnected();
    };
  }, [queryClient, navigate, router, setStatus, setServerBuild]);
}
