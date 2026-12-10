import { type RefObject, useLayoutEffect } from "react";

// How high a sheet that rises from the composer may be: up to the top edge of its column, which cuts off whatever goes
// beyond it. On a small phone with the on-screen keyboard open little is left; the sheet's list then scrolls instead of
// hiding its first entries. Sets `--room-above` on the sheet while it is shown.
export function useRoomAbove(ref: RefObject<HTMLElement | null>, shown: boolean): void {
  useLayoutEffect(() => {
    const sheet = ref.current;
    const anchor = sheet?.offsetParent;
    if (!shown || sheet == null || !(anchor instanceof HTMLElement)) {
      return;
    }
    const column = sheet.closest("[data-panel]") ?? document.documentElement;
    const measure = () => {
      const room = anchor.getBoundingClientRect().top - column.getBoundingClientRect().top;
      sheet.style.setProperty("--room-above", `${Math.max(0, room)}px`);
    };
    measure();
    // The composer grows with its text, the column shrinks with the on-screen keyboard.
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    observer.observe(column);
    return () => observer.disconnect();
  }, [ref, shown]);
}
