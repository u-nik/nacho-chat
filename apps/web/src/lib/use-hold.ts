import { type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { LONG_PRESS_MS } from "@/constants/chat";

interface HoldHandlers {
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onPointerLeave: () => void;
  onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
}

// A button that does one thing on a click and offers more when it is held: `open` runs after a long press with a finger
// or a pen, with `mouse` also with the mouse's main button, and after a right click or the context-menu key (both arrive
// as `contextmenu`). It says whether there was something to offer; if not, the press stays an ordinary click and the
// browser keeps its own menu. For the button itself or an element around several.
export function useHold(open: (target: EventTarget | null) => boolean, mouse = false): HoldHandlers {
  const timer = useRef<number | null>(null);
  // A long press was answered: the click that follows the release does nothing.
  const pressed = useRef(false);

  const cancel = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  // A press that outlasts the element offers nothing any more.
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  return {
    onContextMenu: (event) => {
      if (open(event.target)) {
        event.preventDefault();
        // A touch screen reports a long press this way too, before or after the timer here runs out.
        pressed.current = pressed.current || timer.current !== null;
        cancel();
      }
    },
    onPointerDown: (event) => {
      cancel();
      pressed.current = false;
      if (event.pointerType === "mouse" && !(mouse && event.button === 0)) {
        return;
      }
      const target = event.target;
      timer.current = window.setTimeout(() => {
        timer.current = null;
        pressed.current = open(target);
      }, LONG_PRESS_MS);
    },
    // A finger that lifts or starts to scroll (`pointercancel`) was no long press.
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture: (event) => {
      // A click from the keyboard (`detail` 0) follows no press.
      const swallowed = pressed.current && event.detail !== 0;
      pressed.current = false;
      if (swallowed) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
}
