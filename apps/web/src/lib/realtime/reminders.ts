import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { REMINDER_TOAST_MS } from "@/constants/app";
import { hasErrorCode } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { accountQueries } from "@/lib/queries/account";
import { readNotificationText } from "@/lib/queries/notifications";
import { spaceQueries } from "@/lib/queries/spaces";
import { messagesFor } from "@/messages";

type NotificationEvent = components["schemas"]["NotificationEvent"];

export interface ReminderPlace {
  slug: string;
  conversationId: string;
  messageId: string;
}

export interface Reminders {
  // A reminder has come: it comes up in this window.
  tell: (event: NotificationEvent) => void;
  // What the person saved in the Space has changed: a reminder they have dealt with, perhaps on another device, goes.
  recheck: (spaceId: string) => void;
  // Nobody is signed in any more, or somebody else: nothing of the account stays in view.
  stop: () => void;
}

function toastId(event: NotificationEvent): string {
  return `reminder-${event.messageId}`;
}

// Its text, null where it did not load; "gone" for one the person has dealt with or may not read any more.
async function readText(event: NotificationEvent): Promise<{ title: string; body: string } | null | "gone"> {
  try {
    return (await readNotificationText(event)) ?? null;
  } catch (error) {
    return hasErrorCode(error, "not_found") || hasErrorCode(error, "unauthenticated") ? "gone" : null;
  }
}

// The reminder of a saved message comes up in every open window as well, whatever it shows: the browser stays silent
// while the person looks at the app, and the counter of what is due is in the sidebar of the message's Space alone.
// `open` leads to the message.
export function reminders(queryClient: QueryClient, open: (place: ReminderPlace) => void): Reminders {
  // What is in view, by the message: the time a toast stays does not pass while nobody sees the window.
  const shown = new Map<string, NotificationEvent>();
  let stopped = false;

  const show = async (event: NotificationEvent) => {
    const text = await readText(event);
    const locale = queryClient.getQueryData(accountQueries.current().queryKey)?.locale;
    if (stopped || text === "gone") {
      return;
    }
    const messages = messagesFor(locale);
    const { spaceId, conversationId, messageId } = event;
    const space = queryClient.getQueryData(spaceQueries.list().queryKey)?.items.find((entry) => entry.id === spaceId);
    const forget = () => {
      if (shown.get(messageId) === event) {
        shown.delete(messageId);
      }
    };
    shown.set(messageId, event);
    toast(text?.title ?? messages.saved.reminderUp, {
      // A message reminds once at a time: the next one takes the place of the last.
      id: toastId(event),
      description: text?.body,
      duration: REMINDER_TOAST_MS,
      cancel: { label: messages.common.close, onClick: () => {} },
      onDismiss: forget,
      onAutoClose: forget,
      testId: "toast-reminder",
      ...(space === undefined
        ? {}
        : {
            action: {
              label: messages.saved.toMessage,
              onClick: () => open({ slug: space.slug, conversationId, messageId }),
            },
          }),
    });
  };

  return {
    tell: (event) => void show(event),
    recheck: (spaceId) => {
      for (const event of shown.values()) {
        if (event.spaceId === spaceId) {
          void readText(event).then((text) => {
            // Unless the same message has reminded again since.
            if (text === "gone" && shown.get(event.messageId) === event) {
              toast.dismiss(toastId(event));
            }
          });
        }
      }
    },
    stop: () => {
      stopped = true;
      for (const event of shown.values()) {
        toast.dismiss(toastId(event));
      }
    },
  };
}
