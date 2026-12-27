import { useState } from "react";
import { LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { formatDate } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { RetentionCount } from "@/types";

const DAY_MS = 24 * 60 * 60 * 1000;

interface ShorterPeriod {
  // What the period is for, as its field is labelled.
  scope: string;
  days: number;
  // How many messages it would delete now.
  count: () => Promise<RetentionCount>;
}

interface ShorterPeriods {
  // Whether to go ahead: with nothing to delete sooner, at once.
  confirm: (periods: readonly ShorterPeriod[]) => Promise<boolean>;
  asking: boolean;
  // Why the messages could not be counted; null otherwise.
  error: unknown;
  clearError: () => void;
}

// Before a period that deletes sooner is saved, the person learns how many messages that concerns and from when on
// (specification 3.35).
export function useShorterPeriod(): ShorterPeriods {
  const texts = useMessages().retention.confirm;
  const locale = useLocale();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const confirm = async (periods: readonly ShorterPeriod[]): Promise<boolean> => {
    if (periods.length === 0) {
      return true;
    }
    setAsking(true);
    setError(null);
    try {
      const counts = await Promise.all(periods.map((period) => period.count()));
      const from = formatDate(locale, new Date(Date.now() + LIMITS.retentionNoticeDays * DAY_MS).toISOString());
      const due = periods.map(({ scope, days }, index) => {
        const text = counts[index]?.more === true ? texts.dueMore : texts.due;
        return text({ scope, days, amount: counts[index]?.messages ?? 0 });
      });
      return await alert({
        title: texts.title({ date: from }),
        description: [...due, texts.text({ date: from })].join(" "),
        confirm: texts.confirm,
        tone: "danger",
      });
    } catch (failure) {
      setError(failure);
      return false;
    } finally {
      setAsking(false);
    }
  };

  return { confirm, asking, error, clearError: () => setError(null) };
}
