import { type PointerEvent, type MouseEvent as ReactMouseEvent, useEffect, useRef } from "react";
import { LONG_PRESS_MS } from "@/constants/chat";
import { meantBy, pressable, pressedElement, stillHolding, tapsOn } from "@/lib/press";

interface Presses {
  // A finger held on the element; null where holding asks for nothing.
  onHold: (() => void) | null;
  // A tap on the element; null where a tap asks for nothing.
  onTap: (() => void) | null;
}

// A layer that a press outside closes, though the click reaches what was pressed: a popover, or the suggestions at the
// composer, which are none in a narrow window.
const CLOSING_LAYER = "[data-slot='popover-content'][data-state='open'], [data-closes-outside]";

// For the text in an element with these presses, on a touch screen: something that takes clicks itself keeps the taps on
// it, where a browser would otherwise move them onto a control close by. What a tap does is up to the element around it.
export const KEEPS_TAPS = { onClick: () => undefined };

interface PressHandlers {
  onPointerDown: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: ReactMouseEvent) => void;
  onClick: (event: ReactMouseEvent) => void;
}

// What pressing an element asks for, anywhere but on its links and controls. A finger held on it (touch only) triggers
// `onHold`; the device's own reaction to holding (the context menu, a selection) does not follow then. A click on it
// triggers `onTap`, except for the click of a mouse, which a touch screen may have too, and the one that follows a hold
// or closes a layer.
export function usePress({ onHold, onTap }: Presses): PressHandlers {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const held = useRef(false);
  const ignored = useRef(false);
  const pressed = useRef<Element | null>(null);
  const latest = useRef(onHold);
  useEffect(() => {
    latest.current = onHold;
  });
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };

  return {
    onPointerDown: (event) => {
      cancel();
      held.current = false;
      pressed.current = null;
      // In a layer the element opened, such as a profile card or a menu: React hands on a press there as well.
      if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) {
        return;
      }
      const under = pressedElement(event);
      pressed.current = under;
      // The finger is on something else, and the browser moved the press here.
      const beside = under === null || !event.currentTarget.contains(under);
      // A screen reader's activation comes as a mouse too, but without pressure (TalkBack in Chrome); it is a tap.
      const byMouse = event.pointerType === "mouse" && event.pressure > 0;
      ignored.current = byMouse || document.querySelector(CLOSING_LAYER) !== null;
      if (onHold === null || event.pointerType !== "touch" || beside || !pressable(under)) {
        return;
      }
      start.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
      timer.current = window.setTimeout(() => {
        start.current = null;
        // The element may have stopped asking meanwhile: a message that is being edited by now.
        if (latest.current === null) {
          return;
        }
        held.current = true;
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
    onPointerCancel: () => {
      cancel();
      pressed.current = null;
    },
    onContextMenu: (event) => {
      // Android reports holding as a context menu as well; it belongs to the long press.
      if (held.current || start.current !== null) {
        event.preventDefault();
      }
    },
    onClick: (event) => {
      // Where a click follows the finger lifted from a hold, it belongs to the hold.
      const spent = held.current || ignored.current;
      // A key clicks without having pressed (`detail` 0).
      const from = event.detail === 0 ? null : pressed.current;
      held.current = false;
      ignored.current = false;
      pressed.current = null;
      if (spent || onTap === null || event.defaultPrevented || !(event.target instanceof Element)) {
        return;
      }
      if (tapsOn(event.currentTarget, meantBy(event.target, from))) {
        onTap();
      }
    },
  };
}
