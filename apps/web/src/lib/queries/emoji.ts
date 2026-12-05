import { queryOptions } from "@tanstack/react-query";
import { type EmojiEntry, pickableEmoji } from "@/lib/emoji";
import type { Locale } from "@/lib/locale";

// Namen und Stichwörter der Emoji in der Sprache der Oberfläche. Jede Sprache ist eine eigene Datei des Builds und wird erst geholt, wenn jemand ein Emoji sucht.
async function loadEmoji(locale: Locale): Promise<EmojiEntry[]> {
  const records =
    locale === "de" ? await import("emojibase-data/de/data.json") : await import("emojibase-data/en/data.json");
  return pickableEmoji(records.default);
}

export const emojiKeys = {
  // Die Emoji jeder Sprache: Dateien des Builds, nicht vom Server geholt.
  all: () => ["emoji"] as const,
};

export const emojiQueries = {
  all: (locale: Locale) =>
    queryOptions({
      queryKey: [...emojiKeys.all(), locale] as const,
      queryFn: () => loadEmoji(locale),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
    }),
};
