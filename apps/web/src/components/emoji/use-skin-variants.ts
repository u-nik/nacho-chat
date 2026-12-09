import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LONG_PRESS_MS } from "@/constants/chat";
import type { EmojiEntry } from "@/lib/emoji";

export interface SkinVariantOffer {
  entry: EmojiEntry;
  // The button the skin tones are offered next to.
  anchor: HTMLButtonElement;
}

interface SkinVariants {
  // The emoji whose skin tones are on offer; null: none.
  offer: SkinVariantOffer | null;
  // Offers the skin tones of the emoji this element is the button of, if it has any.
  open: (target: EventTarget | null) => boolean;
  close: () => void;
  // For the element around the emoji buttons.
  handlers: {
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
    onPointerLeave: () => void;
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
  };
}

// Offers the skin tones of one emoji next to it: after a right click or the context-menu key (both arrive as
// `contextmenu`) and after a long press with a finger or a pen; the keyboard shortcut calls `open` itself. The buttons
// say through `data-toned` which emoji have skin tones; any other keeps what the browser does there.
export function useSkinVariants(entries: readonly EmojiEntry[]): SkinVariants {
  const [offer, setOffer] = useState<SkinVariantOffer | null>(null);
  const byEmoji = useMemo(() => new Map(entries.map((entry) => [entry.emoji, entry])), [entries]);
  const timer = useRef<number | null>(null);
  // A long press was answered: the click that follows the release picks nothing.
  const pressed = useRef(false);

  const cancel = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  // A press that outlasts the picker offers nothing any more.
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  const open = (target: EventTarget | null): boolean => {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>("button[data-toned]") : null;
    const entry = button === null ? undefined : byEmoji.get(button.dataset.id ?? "");
    if (button === null || entry === undefined) {
      return false;
    }
    setOffer({ entry, anchor: button });
    return true;
  };

  return {
    offer,
    open,
    close: () => setOffer(null),
    handlers: {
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
        if (event.pointerType === "mouse") {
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
    },
  };
}
