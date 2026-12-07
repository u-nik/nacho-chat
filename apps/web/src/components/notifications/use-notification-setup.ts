import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { onWorkerRequest, tellWorker, watchNotificationAccess, workerRegistration } from "@/lib/browser-notifications";
import { useNotificationStore } from "@/lib/notification-store";
import { spaceQueries } from "@/lib/queries/spaces";
import { usePushRegistration } from "./use-push-registration";

// Was die Anwendung für Benachrichtigungen einmal je Tab einrichtet: den Service Worker, den Blick auf die Erlaubnis des Browsers, das Öffnen einer Nachricht nach dem Klick auf ihre Benachrichtigung und die Anmeldung für Web Push. Der Service Worker erfährt, wer angemeldet ist: Was er von einem anderen Account wusste und noch zeigt, vergisst er.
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

  useEffect(
    () =>
      onWorkerRequest((request) => {
        // Die Adresse einer Nachricht nennt den Kurznamen ihres Space; den kennt die Liste der eigenen Spaces.
        const space = queryClient
          .getQueryData(spaceQueries.list().queryKey)
          ?.items.find((entry) => entry.id === request.spaceId);
        if (space === undefined) {
          return null;
        }
        return () => {
          void navigate({
            to: "/s/$slug/c/$conversationId/m/$messageId",
            params: { slug: space.slug, conversationId: request.conversationId, messageId: request.messageId },
          });
        };
      }),
    [queryClient, navigate],
  );

  usePushRegistration(account.notifications.push);
}
