import type { QueryClient } from "@tanstack/react-query";
import type { components } from "@/lib/api/schema";
import { handToWorker, notificationAccess, tellWorker } from "@/lib/browser-notifications";
import { inDesktopApp } from "@/lib/desktop";
import { announceInDesktopApp } from "@/lib/desktop-notifier";
import { playNotificationSound } from "@/lib/notification-sound";
import { asksToShow, noticeSubject, playsSound } from "@/lib/notifications";
import { accountQueries } from "@/lib/queries/account";

type NotificationEvent = components["schemas"]["NotificationEvent"];

// A message concerns the person. The page hands it to the service worker, which decides for every tab of the browser
// whether it is shown: once, and not while the person is looking at a window of the application (public/sw.js). Where
// the browser shows nothing anyway, the worker only learns of it, so that a later push does not show it again. If the
// worker shows what this page handed it, the page plays the sound, if the person wants that. In the desktop app, the
// app shows it (src/lib/desktop-notifier.ts).
export function announce(queryClient: QueryClient, event: NotificationEvent): void {
  if (inDesktopApp()) {
    void announceInDesktopApp(queryClient, event);
    return;
  }
  if (!asksToShow(notificationAccess())) {
    void tellWorker({ type: "seen", ...noticeSubject(event) });
    return;
  }
  // The worker asks for the account itself; what the page knows applies only if that fails. Without an account in the
  // cache (signed out), the person wants nothing.
  const notifications = queryClient.getQueryData(accountQueries.current().queryKey)?.notifications;
  void handToWorker({
    type: "heard",
    ...noticeSubject(event),
    spaceId: event.spaceId,
    conversationId: event.conversationId,
    browser: notifications?.browser ?? false,
    sound: notifications?.sound ?? false,
  }).then((verdict) => {
    if (playsSound(verdict, navigator.userActivation?.hasBeenActive)) {
      playNotificationSound();
    }
  });
}
