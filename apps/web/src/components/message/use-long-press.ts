import { type PointerEvent, type MouseEvent as ReactMouseEvent, useEffect, useRef } from "react";
import { LONG_PRESS_MS } from "@/constants/chat";
import { pressable, stillHolding } from "@/lib/long-press";

interface LongPressHandlers {
  onPointerDown: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: ReactMouseEvent) => void;
}

// A finger held on the element (touch only, not on a link or a control) triggers `onPress`. The device's own reaction to
// holding (the context menu, a selection) does not follow then.
export function useLongPress(onPress: () => void, enabled: boolean): LongPressHandlers {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const pressed = useRef(false);
  const latest = useRef(onPress);
  useEffect(() => {
    latest.current = onPress;
  });
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };

  return {
    onPointerDown: (event) => {
      cancel();
      pressed.current = false;
      if (!enabled || event.pointerType !== "touch" || !(event.target instanceof Element) || !pressable(event.target)) {
        return;
      }
      start.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      timer.current = window.setTimeout(() => {
        start.current = null;
        pressed.current = true;
        window.getSelection()?.removeAllRanges();
        latest.current();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event) => {
      const now = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      if (start.current !== null && !stillHolding(start.current, now)) {
        cancel();
      }
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event) => {
      // Android reports holding as a context menu as well; it belongs to the long press.
      if (pressed.current || start.current !== null) {
        event.preventDefault();
      }
    },
  };
}
