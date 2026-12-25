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

// The reminder of a saved message comes up in every open window as well, whatever it shows: the browser stays silent
// while the person looks at the app, and the counter of what is due is in the sidebar of the message's Space alone.
// `open` leads to the message. Nothing for one the person has dealt with in the meantime.
export async function tellReminder(
  queryClient: QueryClient,
  event: NotificationEvent,
  open: (place: ReminderPlace) => void,
): Promise<void> {
  let text: { title: string; body: string } | undefined;
  try {
    text = await readNotificationText(event);
  } catch (error) {
    if (hasErrorCode(error, "not_found") || hasErrorCode(error, "unauthenticated")) {
      return;
    }
    // Without its text, the reminder says at least that there is one.
  }
  const account = queryClient.getQueryData(accountQueries.current().queryKey);
  if (account === undefined) {
    // Signed out while the page asked: nothing of the account is shown any more.
    return;
  }
  const texts = messagesFor(account.locale).saved;
  const { spaceId, conversationId, messageId } = event;
  const space = queryClient.getQueryData(spaceQueries.list().queryKey)?.items.find((entry) => entry.id === spaceId);
  toast(text?.title ?? texts.reminderUp, {
    // A message reminds once at a time: the next one takes the place of the last.
    id: `reminder-${messageId}`,
    description: text?.body,
    duration: REMINDER_TOAST_MS,
    testId: "toast-reminder",
    ...(space === undefined
      ? {}
      : { action: { label: texts.toMessage, onClick: () => open({ slug: space.slug, conversationId, messageId }) } }),
  });
}
