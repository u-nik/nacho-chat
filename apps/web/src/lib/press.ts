import { LONG_PRESS_SLOP_PX } from "../constants/chat.ts";

interface Point {
  x: number;
  y: number;
  pointerId: number;
}

interface Pressed {
  closest: (selector: string) => unknown;
}

// Whether a finger that went down at `start` is still holding still at `now`, or has begun to scroll. Only that finger
// counts: WebKit, for one, reports the mouse as moved where it last was whenever the layout beneath it changes.
export function stillHolding(start: Point, now: Point): boolean {
  return now.pointerId !== start.pointerId || Math.hypot(now.x - start.x, now.y - start.y) <= LONG_PRESS_SLOP_PX;
}

// Whether a long press may start on this element: links, controls and fields keep what the device does with them (a
// link's own menu, selecting in a field).
export function pressable(target: Pressed): boolean {
  return target.closest("a[href], button, input, textarea, select, [role='button'], [contenteditable='true']") === null;
}

// Whether a click on `target` is a tap on `element` itself. Its links and controls keep their own click, and so does
// a layer it opened: React hands on a click there as well, though the layer lies elsewhere in the document. An area
// with `data-own-taps` keeps every click in it: a disabled button lets its click through to what lies behind it.
export function tapsOn<Target extends Pressed>(
  element: { contains: (other: Target) => boolean },
  target: Target,
): boolean {
  return element.contains(target) && pressable(target) && target.closest("[data-own-taps]") === null;
}
