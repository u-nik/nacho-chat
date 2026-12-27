import { formatDate } from "@/lib/format";
import type { KeptFor } from "@/lib/retention";
import { useLocale, useMessages } from "@/messages";

// For how long messages are kept, as a sentence, with what follows and when.
export function useRetentionLine(): (kept: KeptFor) => string {
  const texts = useMessages().retention;
  const locale = useLocale();
  return ({ days, next }) =>
    texts.line(days, next === null ? null : { count: next.days, date: formatDate(locale, next.from) });
}
