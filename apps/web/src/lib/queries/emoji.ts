import { queryOptions } from "@tanstack/react-query";
import { type EmojiEntry, pickableEmoji } from "@/lib/emoji";
import type { Locale } from "@/lib/locale";

// Names and keywords of the emoji in the UI language. Each language is a separate file of the build and is fetched only
// when someone searches for an emoji.
async function loadEmoji(locale: Locale): Promise<EmojiEntry[]> {
  const records =
    locale === "de" ? await import("emojibase-data/de/data.json") : await import("emojibase-data/en/data.json");
  return pickableEmoji(records.default);
}

export const emojiKeys = {
  // The emoji of every language: files of the build, not fetched from the server.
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
