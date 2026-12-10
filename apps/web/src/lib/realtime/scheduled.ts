import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { accountQueries } from "@/lib/queries/account";
import { scheduledKeys } from "@/lib/queries/scheduled";
import { watchScheduledFailures } from "@/lib/queries/scheduled-failures";
import { spaceQueries } from "@/lib/queries/spaces";
import { failureOf } from "@/lib/scheduling";
import { messagesFor } from "@/messages";

// Tells the person in this tab that scheduled messages did not go out, once per failure, with the way to the view where
// they pick a new time. Every tab of the person hears the event that reloads the list, so every open device tells it.
// `open` leads to the view of the Space with this short name. The return value ends the watching.
export function tellScheduledFailures(queryClient: QueryClient, open: (slug: string) => void): () => void {
  return watchScheduledFailures(queryClient, scheduledKeys.lists(), Date.now(), (spaceId, failed) => {
    const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
    const texts = messages.scheduled;
    const space = queryClient.getQueryData(spaceQueries.list().queryKey)?.items.find((entry) => entry.id === spaceId);
    for (const message of failed) {
      toast.error(texts.failedNotice, {
        // Unique per failure: a second reload of the same state shows nothing new.
        id: `scheduled-failed-${message.id}-${message.sendAt}`,
        description: texts.failures[failureOf(message)],
        duration: ERROR_TOAST_MS,
        testId: "toast-scheduled-failed",
        ...(space === undefined ? {} : { action: { label: texts.show, onClick: () => open(space.slug) } }),
      });
    }
  });
}
