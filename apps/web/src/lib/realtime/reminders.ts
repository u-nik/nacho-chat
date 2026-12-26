import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { REMINDER_TOAST_MS } from "@/constants/app";
import { hasErrorCode } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { accountQueries, readAccountNow } from "@/lib/queries/account";
import { readNotificationText } from "@/lib/queries/notifications";
import { spaceQueries } from "@/lib/queries/spaces";
import { isQuiet } from "@/lib/quiet";
import { messagesFor } from "@/messages";
import { type Reminders, remindersInView } from "./reminders-in-view";

type NotificationEvent = components["schemas"]["NotificationEvent"];

export interface ReminderPlace {
  slug: string;
  conversationId: string;
  messageId: string;
}

function toastId(event: NotificationEvent): string {
  return `reminder-${event.messageId}`;
}

// Whether the person is not to be disturbed right now. The server holds a reminder back until the end of a quiet time and
// sends it at once then: the page may not have heard of the end yet, so it asks before it believes in a pause.
async function quietNow(queryClient: QueryClient): Promise<boolean> {
  const known = queryClient.getQueryData(accountQueries.current().queryKey);
  if (!isQuiet(known?.quietTime, Date.now())) {
    return false;
  }
  try {
    const account = await readAccountNow();
    return account?.quietTime != null && account.quietTime.until !== null;
  } catch {
    return true;
  }
}

// The reminder of a saved message comes up in every open window as well, whatever it shows: the browser stays silent
// while the person looks at the app, and the counter of what is due is in the sidebar of the message's Space alone.
// `open` leads to the message.
export function reminders(
  queryClient: QueryClient,
  open: (place: ReminderPlace) => void,
): Reminders<NotificationEvent> {
  const inView = remindersInView({
    // Without its text, the reminder says at least that there is one.
    read: async (event: NotificationEvent): Promise<{ title: string; body: string } | null | "gone"> => {
      try {
        return (await readNotificationText(event)) ?? null;
      } catch (error) {
        return hasErrorCode(error, "not_found") || hasErrorCode(error, "unauthenticated") ? "gone" : null;
      }
    },
    show: (event, text, closed) => {
      const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
      const { spaceId, conversationId, messageId } = event;
      const space = queryClient.getQueryData(spaceQueries.list().queryKey)?.items.find((entry) => entry.id === spaceId);
      toast(text?.title ?? messages.saved.reminderUp, {
        id: toastId(event),
        description: text?.body,
        duration: REMINDER_TOAST_MS,
        testId: "toast-reminder",
        // Two buttons beside the text would leave it a narrow column: they stand below it, together at the end.
        classNames: { toast: "flex-wrap", content: "basis-full", cancelButton: "ml-auto", actionButton: "ml-0!" },
        // The library reports its two buttons apart from the other ways a toast goes.
        cancel: { label: messages.common.close, onClick: closed },
        onDismiss: closed,
        onAutoClose: closed,
        ...(space === undefined
          ? {}
          : {
              action: {
                label: messages.saved.toMessage,
                onClick: () => {
                  closed();
                  open({ slug: space.slug, conversationId, messageId });
                },
              },
            }),
      });
    },
    hide: (event) => void toast.dismiss(toastId(event)),
  });
  return {
    ...inView,
    // During a quiet time only a pod of the previous release sends one.
    tell: async (event) => {
      if (!(await quietNow(queryClient))) {
        await inView.tell(event);
      }
    },
  };
}
