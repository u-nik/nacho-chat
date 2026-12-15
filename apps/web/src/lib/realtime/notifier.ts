import type { QueryClient } from "@tanstack/react-query";
import type { components } from "@/lib/api/schema";
import { handToWorker, notificationAccess, tellWorker } from "@/lib/browser-notifications";
import { playNotificationSound } from "@/lib/notification-sound";
import { asksToShow, playsSound } from "@/lib/notifications";
import { accountQueries } from "@/lib/queries/account";

type NotificationEvent = components["schemas"]["NotificationEvent"];

// A message concerns the person. The page hands it to the service worker, which decides for every tab of the browser
// whether it is shown: once, and not while the person is looking at a window of the application (public/sw.js). Where
// the browser shows nothing anyway, the worker only learns of it, so that a later push does not show it again. If the
// worker shows what this page handed it, the page plays the sound, if the person wants that.
export function announce(queryClient: QueryClient, event: NotificationEvent): void {
  if (!asksToShow(notificationAccess())) {
    void tellWorker({ type: "seen", messageId: event.messageId });
    return;
  }
  // The worker asks for the account itself; what the page knows applies only if that fails. Without an account in the
  // cache (signed out), the person wants nothing.
  const notifications = queryClient.getQueryData(accountQueries.current().queryKey)?.notifications;
  void handToWorker({
    type: "heard",
    spaceId: event.spaceId,
    conversationId: event.conversationId,
    messageId: event.messageId,
    browser: notifications?.browser ?? false,
    sound: notifications?.sound ?? false,
  }).then((verdict) => {
    if (playsSound(verdict, navigator.userActivation?.hasBeenActive)) {
      playNotificationSound();
    }
  });
}
