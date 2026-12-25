import type { QueryClient } from "@tanstack/react-query";
import { hasErrorCode } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { showDesktopNotification } from "@/lib/desktop";
import { playNotificationSound } from "@/lib/notification-sound";
import { type Asked, desktopNoticeText, desktopSwitches } from "@/lib/notifications";
import { accountQueries, readAccountNow } from "@/lib/queries/account";
import { readNotificationText } from "@/lib/queries/notifications";
import { messagesFor } from "@/messages";

type NotificationEvent = components["schemas"]["NotificationEvent"];

// The desktop app has no service worker and no push: its window stays open in the background, and the page hears
// everything over its connection (src/lib/realtime/notifier.ts). The page has the app show what the service worker
// would show, by the same rules (src/lib/notifications.ts, desktopSwitches); the app shows nothing while the person
// sits in front of its window. Only one page runs in the app, so nobody else has to agree on what is shown.
export async function announceInDesktopApp(queryClient: QueryClient, event: NotificationEvent): Promise<void> {
  const known = queryClient.getQueryData(accountQueries.current().queryKey);
  const account = await ask(readAccountNow());
  const switches = desktopSwitches(account, known, Date.now());
  if (!switches.browser) {
    return;
  }
  const quietTime = "data" in account ? account.data.quietTime : known?.quietTime;
  const notice = desktopNoticeText(await ask(readNotificationText(event.spaceId, event.messageId)), quietTime);
  if (!notice.show) {
    return;
  }
  // The session has ended while the page asked: the account left the cache with it (lib/queries/session.ts,
  // forgetSession), and nothing of the account is shown any more.
  if (queryClient.getQueryData(accountQueries.current().queryKey) === undefined) {
    return;
  }
  const locale = "data" in account ? account.data.locale : known?.locale;
  const texts = messagesFor(locale).notify.desktop;
  const shown = await showDesktopNotification({
    title: notice.text?.title ?? texts.unknownTitle,
    body: notice.text?.body ?? texts.unknownBody,
    spaceId: event.spaceId,
    conversationId: event.conversationId,
    messageId: event.messageId,
  });
  // Without the browser's question whether the person has clicked into the page yet (lib/notifications.ts,
  // playsSound): the app's web view plays without that, and its window often has never been in front.
  if (shown && switches.sound) {
    playNotificationSound();
  }
}

async function ask<T>(request: Promise<T | undefined>): Promise<Asked<T>> {
  try {
    const data = await request;
    return data === undefined ? { failed: "other" } : { data };
  } catch (error) {
    if (hasErrorCode(error, "unauthenticated")) {
      return { failed: "unauthenticated" };
    }
    return { failed: hasErrorCode(error, "not_found") ? "not_found" : "other" };
  }
}
