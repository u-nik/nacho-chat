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

// Der Takt dieses Tabs (lib/notifications.ts). Er gehört zum Tab, nicht zum Account: Was nach einer Abmeldung noch wartet, zeigt `wanted` nicht mehr.
let pace: Pace<NotificationEvent> = idlePace();

// Ob die Person in diesem Augenblick eine Benachrichtigung will: mit Erlaubnis und Schalter, und nur, wenn sie gerade nicht hinsieht. Ohne Account im Cache (abgemeldet) will sie keine.
function wanted(queryClient: QueryClient): boolean {
  const enabled = queryClient.getQueryData(accountQueries.current().queryKey)?.notifications.browser ?? false;
  return showsNotification(notificationAccess(), enabled, document.hasFocus());
}

async function show(queryClient: QueryClient, event: NotificationEvent): Promise<void> {
  // Zwischen dem Event und diesem Augenblick kann die Frist einer früheren Benachrichtigung liegen: Wer inzwischen hinsieht oder abgeschaltet hat, bekommt keine mehr.
  if (!wanted(queryClient)) {
    return;
  }
  // Den Schalter „Im Browser“ kann ein anderer Tab umgelegt haben; davon hört dieser nichts. Neben dem Text fragt er deshalb jedes Mal den Account neu. Scheitert das, gilt, was er weiß.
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
    // Die Nachricht ist inzwischen gelöscht, oder die Person gehört nicht mehr dazu: Dann gibt es nichts zu melden. Scheitert nur der Abruf, sagt die Seite wie der Service Worker wenigstens, dass es Neues gibt.
    if (hasErrorCode(text.reason, "not_found")) {
      return;
    }
    const texts = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale).notify.fallback;
    await showPlainNotification(texts.title, texts.body, event);
  } catch {
    // Der Browser zeigt sie nicht: Die Zähler der Anwendung zeigen die Nachricht weiter.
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

// Eine Nachricht geht die Person etwas an. Der Service Worker erfährt es immer, damit ein späterer Push sie nicht noch einmal zeigt; der Browser meldet sie, wenn die Person es will und gerade nicht hinsieht. In einer belebten Konversation bleibt es bei einer Benachrichtigung je Frist, der neuesten.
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
