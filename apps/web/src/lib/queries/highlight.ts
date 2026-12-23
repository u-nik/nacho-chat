import { queryOptions } from "@tanstack/react-query";
import type { CodeLanguage } from "@/lib/code-language";
import { highlight } from "@/lib/highlight-runner";

export const highlightKeys = {
  // All syntax colors: computed in the browser, not fetched from the server.
  all: () => ["highlight"] as const,
};

export const highlightQueries = {
  // The colored lines of a code block; null: it stays plain. In the cache because the history tears rows down and
  // builds them up again: a block that already had colors shows them again at once, and one that took too long is not
  // tried again while the cache keeps it.
  code: (language: CodeLanguage, code: string) =>
    queryOptions({
      queryKey: [...highlightKeys.all(), language, code] as const,
      queryFn: () => highlight(code, language),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
};
