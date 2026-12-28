import { useEffect, useReducer } from "react";
import { formatTimeIn, timeZoneName } from "@/lib/format";
import { clockGap, untilNextMinute } from "@/lib/profile-card";
import { useLocale, useMessages } from "@/messages";

// What the clock of a member shows now and how far it is from one's own ("14:20, 1 hour behind you"); on one's own card
// only the time. It moves on with every minute. null without a zone, and for one that this browser does not know.
export function useLocalTime(timeZone: string | undefined, own: boolean): string | null {
  const texts = useMessages().profileCard.localTimes;
  const locale = useLocale();
  const [, tick] = useReducer((times: number) => times + 1, 0);
  const shown = timeZone !== undefined;
  useEffect(() => {
    if (!shown) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        tick();
        wait();
      }, untilNextMinute(Date.now()));
    };
    wait();
    return () => clearTimeout(timer);
  }, [shown]);
  if (timeZone === undefined) {
    return null;
  }
  const now = new Date();
  const gap = clockGap(timeZone, timeZoneName(), now);
  if (gap === null) {
    return null;
  }
  const time = formatTimeIn(locale, now, timeZone);
  if (own) {
    return time;
  }
  const { direction, hours, minutes } = gap;
  if (direction === "same") {
    return texts.same({ time });
  }
  if (minutes === 0) {
    return texts[direction].hours({ time, hours });
  }
  return hours === 0 ? texts[direction].minutes({ time, minutes }) : texts[direction].both({ time, hours, minutes });
}
