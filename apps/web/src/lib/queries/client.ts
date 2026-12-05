import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { describeError, isRetryable } from "@/lib/api/errors";
import { messagesFor } from "@/messages";
import { accountQueries } from "./account";

declare module "@tanstack/react-query" {
  interface Register {
    // Titel eines Toasts, der den Fehler einer Mutation meldet; ersetzt ein eigenes `onError`.
    mutationMeta: { errorToast?: string };
  }
}

const MAX_RETRIES = 2;
// Ein Fehler bleibt länger stehen als eine Bestätigung: Die Referenz soll sich abschreiben lassen.
const ERROR_TOAST_MS = 10_000;

function reportMutationError(title: string, error: unknown): void {
  const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
  const description = describeError(error, messages.errors);
  const lines = [description.title];
  if (description.requestId !== "") {
    lines.push(messages.errorView.reference(description.requestId));
  }
  toast.error(title, {
    description: lines.join("\n"),
    duration: ERROR_TOAST_MS,
    testId: `toast-error-${description.code}`,
  });
}

// Wiederholt wird nur, was der Fehlerkatalog erlaubt; nachgeladen nach dem Neuaufbau der Verbindung, nicht beim Fokus.
export const queryClient: QueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      const title = mutation.meta?.errorToast;
      if (title !== undefined) {
        reportMutationError(title, error);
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
