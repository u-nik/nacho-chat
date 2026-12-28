import { formatDate } from "@/lib/format";
import type { KeptFor } from "@/lib/retention";
import { useLocale, useMessages } from "@/messages";

// For how long messages are kept, as a sentence, with what follows and when.
export function useRetentionLine(): (kept: KeptFor) => string {
  const texts = useMessages().retention.line;
  const locale = useLocale();
  return ({ days, next }) => {
    const now = days === null ? texts.now.forever : texts.now.days({ count: days });
    if (next === null) {
      return now;
    }
    const date = formatDate(locale, next.from);
    return `${now} ${next.days === null ? texts.next.forever({ date }) : texts.next.days({ date, count: next.days })}`;
  };
}
