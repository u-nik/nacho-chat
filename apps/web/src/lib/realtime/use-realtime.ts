import { useQueryClient } from "@tanstack/react-query";
import { type AnyRouter, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { hasErrorCode } from "@/lib/api/errors";
import { tellWorker } from "@/lib/browser-notifications";
import { ACCOUNT_DELETION_MUTATION, accountQueries } from "@/lib/queries/account";
import { reloadStart } from "@/lib/queries/bootstrap";
import { reloadBadgeSoon } from "@/lib/queries/notifications";
import { forgetSession } from "@/lib/queries/session";
import { ownMemberIdIn } from "@/lib/queries/spaces";
import { arrivedLive } from "./arrivals";
import { recheckBlocked, tellBlocked } from "./blocked-file";
import { applyEvent, reloadAfterInterruption } from "./cache";
import { connectRealtime } from "./connection";
import { announce } from "./notifier";
import { usePresenceStore } from "./presence-store";
import { reminders } from "./reminders";
import { tellScheduledFailures } from "./scheduled";
import { signals } from "./signals";
import { useRealtimeStore } from "./store";
import { useTypingStore } from "./typing-store";

// The connection uses the same origin as the app; the ingress routes /ws to realtime.
const SOCKET_PATH = "/ws";

// The short name of the Space the address shows; during a switch, the one it is switching to. null where the address
// shows none.
function shownSlug(router: AnyRouter): string | null {
  const match = router.matchRoute(
    { to: "/s/$slug" },
    { fuzzy: true, includeSearch: false, pending: router.state.status === "pending" },
  );
  const slug: unknown = match === false ? null : match.slug;
  return typeof slug === "string" ? slug : null;
}

// The only place where events are read: the build goes into the connection's store, ephemeral state (who is typing, who
// is there) into its stores, a notification to the browser, everything else through `applyEvent` into the query cache.
export function useRealtime(): void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const setStatus = useRealtimeStore((state) => state.setStatus);
  const setServerBuild = useRealtimeStore((state) => state.setServerBuild);

  useEffect(() => {
    const sessionEnded = () => {
      // If the session ends because the person deletes their account, the response to the deletion leads to the page
      // for it, whether it arrives before or after the end.
      const deleting = queryClient.isMutating({ mutationKey: [...ACCOUNT_DELETION_MUTATION] }) > 0;
      if (deleting || router.latestLocation.pathname === router.buildLocation({ to: "/account-deleted" }).pathname) {
        return;
      }
      forgetSession(queryClient);
      void navigate({ to: "/signed-out", ignoreBlocker: true });
    };

    let greeted = false;

    const stopTelling = tellScheduledFailures(
      queryClient,
      (slug) => void navigate({ to: "/s/$slug/drafts", params: { slug }, search: { tab: "scheduled" } }),
    );
    const reminder = reminders(
      queryClient,
      (params) => void navigate({ to: "/s/$slug/c/$conversationId/m/$messageId", params }),
    );
    const stop = connectRealtime(SOCKET_PATH, {
      onStatus: (status) => {
        setStatus(status);
        if (status !== "open") {
          // Without a connection the tab does not learn who stops typing or leaves.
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
          if (event.kind === "reminder") {
            void reminder.tell(event);
          }
          // The number on the app's icon may have grown, even where the counters stay the same (a mention in a reply).
          reloadBadgeSoon(queryClient);
          // A notice in a thread the person does not follow reaches the open thread through the cache.
          applyEvent(queryClient, event);
          return;
        }
        if (event.type === "file.blocked") {
          void tellBlocked(queryClient, event);
          return;
        }
        if (event.type === "message.created") {
          const { message } = event;
          useTypingStore.getState().sent(message.conversationId, message.threadRootId, message.author.id);
          // Before the cache has it, so that its row rises. One's own message shows at once as it is sent.
          if (message.author.id !== ownMemberIdIn(queryClient, event.spaceId)) {
            arrivedLive(message.id);
          }
        }
        if (event.type === "saved.changed") {
          void reminder.recheck(event.spaceId);
        }
        if (event.type === "resync") {
          void recheckBlocked(queryClient);
          void reminder.recheck();
        }
        if (event.type === "hello" || event.type === "resync") {
          // Conversations may have been marked as read while this page heard nothing.
          void tellWorker({ type: "read" });
        }
        if (event.type === "threads.changed" && event.messageId === undefined) {
          // Marked as read, on whichever device: what notified the person of it goes here as well.
          void tellWorker({ type: "read" });
          reloadBadgeSoon(queryClient);
        }
        if (event.type === "conversations.changed" || event.type === "memberships.changed" || event.type === "resync") {
          // Before this event, the server re-sorted what the connection hears.
          signals.regrouped();
        }
        if (event.type === "hello") {
          setServerBuild(event.build);
          // The tab hears events only from the first hello on; startup fetches once more what happened between startup
          // and the hello. Later hellos follow a drop (onReconnected).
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
        void reminder.recheck();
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
      stopTelling();
      reminder.stop();
      signals.disconnected();
    };
  }, [queryClient, navigate, router, setStatus, setServerBuild]);
}
