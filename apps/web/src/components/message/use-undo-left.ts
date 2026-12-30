import { useEffect, useState } from "react";
import { LIMITS } from "@/constants/limits";
import { undoLeft } from "@/lib/acknowledgements";

// The end of the period is over for sure once this much has passed: a timer may fire a moment early.
const SLACK_MS = 100;

// Whether the person can still take back an acknowledgement they gave at `acknowledgedAt`: for a few minutes after it, by
// the clock of their device. If that is behind the server's, some time is left when the timer fires, and it starts again;
// a click in that time is refused by the server.
export function useUndoLeft(acknowledgedAt: string | undefined): boolean {
  const [now, setNow] = useState(() => new Date());
  // `now` may be from before the click: that leaves too much time, never too little.
  const possible = undoLeft(acknowledgedAt, now, LIMITS.acknowledgementUndoMinutes) > 0;
  useEffect(() => {
    if (acknowledgedAt === undefined || !possible) {
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(
        () => {
          const then = new Date();
          setNow(then);
          if (undoLeft(acknowledgedAt, then, LIMITS.acknowledgementUndoMinutes) > 0) {
            wait();
          }
        },
        undoLeft(acknowledgedAt, new Date(), LIMITS.acknowledgementUndoMinutes) + SLACK_MS,
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [acknowledgedAt, possible]);
  return possible;
}
