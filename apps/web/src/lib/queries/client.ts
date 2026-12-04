import { QueryClient } from "@tanstack/react-query";
import { isRetryable } from "@/lib/api/errors";

const MAX_RETRIES = 2;

// Wiederholt wird nur, was der Fehlerkatalog erlaubt; nachgeladen nach dem Neuaufbau der Verbindung, nicht beim Fokus.
export const queryClient = new QueryClient({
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
