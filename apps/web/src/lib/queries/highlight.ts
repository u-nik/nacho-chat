import { queryOptions } from "@tanstack/react-query";
import type { CodeLanguage } from "@/lib/code-language";
import { highlightCode } from "@/lib/highlight";

export const highlightKeys = {
  // Alle Syntaxfarben: im Browser gerechnet, nicht vom Server geholt.
  all: () => ["highlight"] as const,
};

export const highlightQueries = {
  // Die farbigen Zeilen eines Codeblocks. Im Cache, weil der Verlauf Zeilen abbaut und wieder aufbaut: Ein Block, der schon Farben hatte, zeigt sie sofort wieder.
  code: (language: CodeLanguage, code: string) =>
    queryOptions({
      queryKey: [...highlightKeys.all(), language, code] as const,
      queryFn: () => highlightCode(code, language),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
};
