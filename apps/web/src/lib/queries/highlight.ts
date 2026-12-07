import { queryOptions } from "@tanstack/react-query";
import type { CodeLanguage } from "@/lib/code-language";
import { highlightCode } from "@/lib/highlight";

export const highlightKeys = {
  // All syntax colors: computed in the browser, not fetched from the server.
  all: () => ["highlight"] as const,
};

export const highlightQueries = {
  // The colored lines of a code block. In the cache because the history tears rows down and builds them up again: a
  // block that already had colors shows them again at once.
  code: (language: CodeLanguage, code: string) =>
    queryOptions({
      queryKey: [...highlightKeys.all(), language, code] as const,
      queryFn: () => highlightCode(code, language),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
};
