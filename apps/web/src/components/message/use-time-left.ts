import { useEffect, useReducer } from "react";
import { nextTick } from "@/lib/self-deleting";

// How many milliseconds are left until a moment by this device's clock, 0 once it has passed, null without one. The
// component renders again whenever the time left reads differently (`timeLeft`), and as soon as the page shows again:
// timers rest while the device sleeps.
export function useTimeLeft(until: number | null): number | null {
  const [, tick] = useReducer((ticks: number) => ticks + 1, 0);

  useEffect(() => {
    if (until === null) {
      return;
    }
    let timer: number | undefined;
    const wait = () => {
      window.clearTimeout(timer);
      const next = nextTick(until - Date.now());
      if (next > 0) {
        timer = window.setTimeout(run, next);
      }
    };
    const run = () => {
      tick();
      wait();
    };
    wait();
    document.addEventListener("visibilitychange", run);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [until]);

  return until === null ? null : Math.max(until - Date.now(), 0);
}
