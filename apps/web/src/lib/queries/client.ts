import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { describeError, type ErrorTexts, isRetryable } from "@/lib/api/errors";
import { messagesFor } from "@/messages";
import { accountQueries } from "./account";
import { conversationKeys } from "./conversations";
import { watchMuting } from "./muting";
import { unreadQueries } from "./unread";

declare module "@tanstack/react-query" {
  interface Register {
    // `errorToast` meldet den Fehler einer Mutation als Toast mit diesem Titel; `errorTexts` sind Texte je Code, genauer als der Katalog.
    mutationMeta: { errorToast?: string; errorTexts?: ErrorTexts };
  }
}

const MAX_RETRIES = 2;
// Ein Fehler bleibt länger stehen als eine Bestätigung: Die Referenz soll sich abschreiben lassen.
const ERROR_TOAST_MS = 10_000;

// Meldet den Fehler einer Mutation als Toast: für Mutationen mit `errorToast` und dort, wo nach dem Fehler sonst nichts sagt, dass die Aktion scheiterte.
export function reportMutationError(title: string, error: unknown, texts?: ErrorTexts): void {
  const messages = messagesFor(queryClient.getQueryData(accountQueries.current().queryKey)?.locale);
  const description = describeError(error, messages.errors, texts);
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

watchMuting(queryClient, conversationKeys.lists(), unreadQueries.counts().queryKey);
