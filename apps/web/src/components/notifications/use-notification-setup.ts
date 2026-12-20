import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { onWorkerRequest, tellWorker, watchNotificationAccess, workerRegistration } from "@/lib/browser-notifications";
import { wantCall } from "@/lib/call-session";
import { onDesktopRequest } from "@/lib/desktop";
import { useNotificationStore } from "@/lib/notification-store";
import { spaceQueries } from "@/lib/queries/spaces";
import { usePushRegistration } from "./use-push-registration";

// What the application sets up for notifications once per tab: the service worker, watching the browser's permission,
// opening a message after a click on its notification (in the desktop app, the app reports the click), and the Web Push
// registration. The service worker learns who is signed in: whatever it knew about another account and still shows, it
// forgets.
export function useNotificationSetup(): void {
  const account = useSignedInAccount();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const setAccess = useNotificationStore((state) => state.setAccess);

  useEffect(() => {
    const stop = watchNotificationAccess(setAccess);
    void workerRegistration();
    return stop;
  }, [setAccess]);

  useEffect(() => {
    void tellWorker({ type: "account", accountId: account.id });
  }, [account.id]);

  // What opens the message of a notification; null if this page cannot.
  const opener = useCallback(
    (request: { spaceId: string; conversationId: string; messageId: string; callId?: string }) => {
      // A message's address names the slug of its Space; the list of the person's Spaces knows it.
      const space = queryClient
        .getQueryData(spaceQueries.list().queryKey)
        ?.items.find((entry) => entry.id === request.spaceId);
      if (space === undefined) {
        return null;
      }
      return () => {
        // "Join" on the notification of a call: the conversation joins it once it shows it.
        if (request.callId !== undefined) {
          wantCall(request.callId);
        }
        void navigate({
          to: "/s/$slug/c/$conversationId/m/$messageId",
          params: { slug: space.slug, conversationId: request.conversationId, messageId: request.messageId },
        });
      };
    },
    [queryClient, navigate],
  );

  useEffect(() => onWorkerRequest(opener), [opener]);

  useEffect(
    () =>
      onDesktopRequest((request) => {
        if (request.type === "open") {
          opener(request)?.();
        }
      }),
    [opener],
  );

  usePushRegistration(account.notifications.push);
}
