import { isLive } from "@/lib/live-messages";

// When the messages of the last moment arrived through their event (src/lib/live-messages.ts). A plain map and no
// store: no view follows it, a row reads it once when it first renders.
const arrivals = new Map<string, number>();

export function arrivedLive(id: string, now: number = Date.now()): void {
  for (const [known, at] of arrivals) {
    if (!isLive(at, now)) {
      arrivals.delete(known);
    }
  }
  arrivals.set(id, now);
}

export function justArrived(id: string, now: number = Date.now()): boolean {
  return isLive(arrivals.get(id), now);
}
