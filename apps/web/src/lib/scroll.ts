import { HISTORY_END_THRESHOLD_PX } from "@/constants/chat";

// Whether the bottom end is in view, from the element itself.
export function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
}
