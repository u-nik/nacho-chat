import { HISTORY_END_THRESHOLD_PX } from "@/constants/chat";

// Whether the bottom end is in view, from the element itself.
export function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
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
