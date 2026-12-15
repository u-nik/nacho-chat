import { LONG_PRESS_SLOP_PX } from "../constants/chat.ts";

interface Point {
  x: number;
  y: number;
  pointerId: number;
}

// Whether a finger that went down at `start` is still holding still at `now`, or has begun to scroll. Only that finger
// counts: WebKit, for one, reports the mouse as moved where it last was whenever the layout beneath it changes.
export function stillHolding(start: Point, now: Point): boolean {
  return now.pointerId !== start.pointerId || Math.hypot(now.x - start.x, now.y - start.y) <= LONG_PRESS_SLOP_PX;
}

// Whether a long press may start on this element: links, controls and fields keep what the device does with them (a
// link's own menu, selecting in a field).
export function pressable(target: { closest: (selector: string) => unknown }): boolean {
  return target.closest("a[href], button, input, textarea, select, [role='button'], [contenteditable='true']") === null;
}
