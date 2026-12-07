import type { QueryClient } from "@tanstack/react-query";
import { NOTIFICATION_PACE_MS } from "@/constants/chat";
import { hasErrorCode } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import {
  notificationAccess,
  showMessageNotification,
  showPlainNotification,
  tellWorker,
} from "@/lib/browser-notifications";
import { idlePace, offered, type Pace, showsNotification, taken } from "@/lib/notifications";
import { accountQueries } from "@/lib/queries/account";
import { notificationQueries } from "@/lib/queries/notifications";
import { messagesFor } from "@/messages";

type NotificationEvent = components["schemas"]["NotificationEvent"];

// This tab's pace (lib/notifications.ts). It belongs to the tab, not to the account: whatever is still waiting after a
// sign-out, `wanted` no longer shows.
let pace: Pace<NotificationEvent> = idlePace();

// Whether the person wants a notification at this moment: with permission and the switch on, and only when they are not
// looking right now. Without an account in the cache (signed out), they want none.
function wanted(queryClient: QueryClient): boolean {
  const enabled = queryClient.getQueryData(accountQueries.current().queryKey)?.notifications.browser ?? false;
  return showsNotification(notificationAccess(), enabled, document.hasFocus());
}

async function show(queryClient: QueryClient, event: NotificationEvent): Promise<void> {
  // Between the event and this moment there may be the delay of an earlier notification: whoever is looking by now or
  // has switched notifications off gets none any more.
  if (!wanted(queryClient)) {
    return;
  }
  // Another tab may have flipped the "In the browser" switch; this tab hears nothing of it. Besides the text, it
  // therefore asks for the account again every time. If that fails, what it knows applies.
  const [text] = await Promise.allSettled([
    queryClient.fetchQuery(notificationQueries.detail(event.spaceId, event.messageId)),
    queryClient.fetchQuery({ ...accountQueries.current(), staleTime: 0, retry: false, networkMode: "always" }),
  ]);
  if (!wanted(queryClient)) {
    return;
  }
  try {
    if (text.status === "fulfilled") {
      await showMessageNotification(text.value);
      return;
    }
    // The message has been deleted in the meantime, or the person no longer belongs to the conversation: then there is
    // nothing to report. If only the fetch fails, the page, like the service worker, at least says that there is
    // something new.
    if (hasErrorCode(text.reason, "not_found")) {
      return;
    }
    const texts = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale).notify.fallback;
    await showPlainNotification(texts.title, texts.body, event);
  } catch {
    // The browser does not show it: the app's counters keep showing the message.
  }
}

function next(queryClient: QueryClient): void {
  const step = taken(pace);
  pace = step.pace;
  if (step.item === null) {
    return;
  }
  void show(queryClient, step.item).finally(() => setTimeout(() => next(queryClient), NOTIFICATION_PACE_MS));
}

// A message concerns the person. The service worker always learns of it, so that a later push does not show it again;
// the browser reports it if the person wants that and is not looking right now. In a busy conversation it stays at one
// notification per interval, the newest.
export function announce(queryClient: QueryClient, event: NotificationEvent): void {
  void tellWorker({ type: "seen", messageId: event.messageId });
  if (!wanted(queryClient)) {
    return;
  }
  const step = offered(pace, event);
  pace = step.pace;
  if (step.start) {
    next(queryClient);
  }
}
