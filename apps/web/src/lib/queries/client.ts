import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { describeError, type ErrorTexts, hasErrorCode, isRetryable } from "@/lib/api/errors";
import { messagesFor } from "@/messages";
import { accountQueries } from "./account";
import { reloadActivitySoon } from "./activity";
import { conversationKeys } from "./conversations";
import { watchMuting } from "./muting";
import { spaceQueries } from "./spaces";
import { spaceOfKey } from "./sync";
import { unreadQueries } from "./unread";

declare module "@tanstack/react-query" {
  interface Register {
    // `errorToast` reports a mutation's error as a toast with this title; `errorTexts` are texts per code, more
    // specific than the catalog.
    mutationMeta: { errorToast?: string; errorTexts?: ErrorTexts };
  }
}

const MAX_RETRIES = 2;

// Reports a mutation's error as a toast: for mutations with `errorToast` and wherever nothing else says after the error
// that the action failed.
export function reportMutationError(title: string, error: unknown, texts?: ErrorTexts): void {
  const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
  const description = describeError(error, messages.errors, texts);
  const lines = [description.title];
  if (description.requestId !== "") {
    lines.push(messages.errorView.reference({ requestId: description.requestId }));
  }
  toast.error(title, {
    description: lines.join("\n"),
    duration: ERROR_TOAST_MS,
    testId: `toast-error-${description.code}`,
  });
}

// Only what the error catalog allows is retried; data reloads after the connection is re-established, not on focus.
export const queryClient: QueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      // What the person may has changed since the page last heard of it: the list of Spaces carries it, and whatever is
      // no longer theirs to do goes away.
      if (hasErrorCode(error, "forbidden")) {
        void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey, exact: true });
      }
      const title = mutation.meta?.errorToast;
      if (title !== undefined) {
        reportMutationError(title, error, mutation.meta?.errorTexts);
      }
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => failureCount < MAX_RETRIES && isRetryable(error),
    },
    mutations: {
      retry: false,
    },
  },
});

// The activity shows nothing from a muted conversation.
watchMuting(queryClient, conversationKeys.lists(), unreadQueries.counts().queryKey, (list) => {
  const spaceId = spaceOfKey(list);
  if (spaceId !== null) {
    reloadActivitySoon(queryClient, spaceId, { mentions: true });
  }
});
