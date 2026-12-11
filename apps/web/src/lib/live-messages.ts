import { LIVE_MS } from "../constants/chat.ts";

// Which messages arrived live, through the realtime event: only they rise into the history (DESIGN.md, Focus and
// motion), never what loading or scrolling brings. The history does not find this out from the DOM; a row that renders
// again later, after scrolling away and back, stays where it is. The arrivals themselves are kept in
// `src/lib/realtime/arrivals.ts`.

export function isLive(arrivedAt: number | undefined, now: number): boolean {
  return arrivedAt !== undefined && now - arrivedAt < LIVE_MS;
}
