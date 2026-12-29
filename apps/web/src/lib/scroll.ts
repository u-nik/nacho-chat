import { HISTORY_END_THRESHOLD_PX } from "../constants/chat.ts";

// Whether the bottom end is in view, from the element itself.
export function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
}

// Where a view stands in its content: its upper edge and how high it is.
export interface Stand {
  top: number;
  height: number;
}

export function standOf(scroller: HTMLElement): Stand {
  return { top: scroller.scrollTop, height: scroller.clientHeight };
}

// Whether a view was moved up in its content, as by a person who scrolls back. Its upper edge alone does not tell: a
// view that gets higher at the end of its content is pushed up by the browser, with its lower edge where it was. Up to
// two pixels are what the browser rounds.
export function movedUp(from: Stand, to: Stand): boolean {
  return to.top < from.top - 2 && to.top + to.height < from.top + from.height - 2;
}

// Where a view that was pinned to the end counts as standing now; null if it is not there and was moved up. What has
// come below it meanwhile does not count. Steps too small to tell add up: the place they began at stays.
export function stillPinned(from: Stand | null, scroller: HTMLElement): Stand | null {
  const stand = standOf(scroller);
  if (isAtBottom(scroller)) {
    return stand;
  }
  if (from === null || movedUp(from, stand)) {
    return null;
  }
  return stand.top < from.top && stand.height === from.height ? from : stand;
}

// The element that scrolls this one, from the styles in effect.
export function scrollerOf(element: Element): Element | null {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (/^(?:auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
      return parent;
    }
  }
  return null;
}
