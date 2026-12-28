import { useEffect, useReducer } from "react";
import { type ShownEnding, shownStatus, statusCheckDelay, statusEnding } from "@/lib/custom-status";
import { formatDay, formatUntil } from "@/lib/format";
import type { Locale } from "@/lib/locale";
import { type Messages, useLocale, useMessages } from "@/messages";
import type { CustomStatus } from "@/types";

export interface CustomStatusView {
  status: CustomStatus;
  // Until when it lasts, as a sentence of its own; null without an end.
  until: string | null;
  // The whole of it in words, for a screen reader.
  label: string;
}

function endingText(texts: Messages["customStatus"], locale: Locale, ending: ShownEnding, now: Date): string {
  switch (ending.kind) {
    case "midnight":
      return texts.untilMidnight;
    case "day":
      return texts.untilDay({ day: formatDay(locale, ending.at, now) });
    case "time":
      return texts.until({ at: formatUntil(locale, ending.at, now) });
  }
}

// When a status ends that has this end, as a sentence of its own.
export function useStatusEnding(): (expiresAt: string) => string {
  const texts = useMessages().customStatus;
  const locale = useLocale();
  return (expiresAt) => {
    const now = new Date();
    return endingText(texts, locale, statusEnding(expiresAt, now), now);
  };
}

// The status of a member for as long as it lasts, with the words for it; null without one. At its end it goes by the
// clock of the device: the server says so to everybody a little later (docs/specification.md 3.13).
export function useCustomStatus(status: CustomStatus | null | undefined): CustomStatusView | null {
  const texts = useMessages().customStatus;
  const ending = useStatusEnding();
  const [, lookAgain] = useReducer((times: number) => times + 1, 0);
  const shown = shownStatus(status, Date.now());
  const expiresAt = shown?.expiresAt ?? null;
  useEffect(() => {
    if (expiresAt === null) {
      return;
    }
    const end = Date.parse(expiresAt);
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const now = new Date();
      timer = setTimeout(
        () => {
          const over = Date.now() >= end;
          // On another day, the end is named differently: "tomorrow" has become today.
          if (over || new Date().toDateString() !== now.toDateString()) {
            lookAgain();
          }
          if (!over) {
            wait();
          }
        },
        statusCheckDelay(end, now.getTime()),
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [expiresAt]);
  if (shown === null) {
    return null;
  }
  const emoji = shown.customEmoji === undefined ? shown.emoji : `:${shown.customEmoji.name}:`;
  const until = expiresAt === null ? null : ending(expiresAt);
  const words = `${emoji} ${shown.text}`.trim();
  return {
    status: shown,
    until,
    label: until === null ? texts.label({ status: words }) : texts.labelUntil({ status: words, until }),
  };
}
