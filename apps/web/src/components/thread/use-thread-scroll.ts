import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { HISTORY_END_THRESHOLD_PX } from "@/constants/chat";

interface ThreadScrollOptions {
  // The keys of the first and the last row: if the first changes, something was added at the top; if the last changes,
  // at the bottom.
  firstKey: string | null;
  lastKey: string | null;
  // When something was last submitted: whoever sends keeps reading at the end.
  lastQueuedAt: string | null;
  // The reply at which a permalink opens the thread.
  anchorId: string | null;
}

interface ThreadScroll {
  scrollerRef: RefObject<HTMLDivElement | null>;
  // The end of the replies is visible.
  atBottom: boolean;
  onScroll: () => void;
  // Before loading more at the top: the reading position stays put when the older replies are added.
  holdPosition: () => void;
}

// Scrolling in a thread. It opens at the linked reply, otherwise at the "New" divider, otherwise at the end; whoever is
// at the end stays there when replies are added.
export function useThreadScroll({ firstKey, lastKey, lastQueuedAt, anchorId }: ThreadScrollOptions): ThreadScroll {
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Whatever is read from the DOM is kept in state: other hooks' effects depend on it.
  const [atBottom, setAtBottom] = useState(true);
  const sticks = useRef(true);
  const heldFromEnd = useRef<number | null>(null);

  const measure = () => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
    sticks.current = bottom;
    setAtBottom(bottom);
  };

  const jumpToEnd = () => {
    const scroller = scrollerRef.current;
    if (scroller !== null) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    sticks.current = true;
    setAtBottom(true);
  };

  const open = useEffectEvent(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const linked = anchorId === null ? null : scroller.querySelector(`[data-message-id="${CSS.escape(anchorId)}"]`);
    const target = linked ?? scroller.querySelector('[data-testid="unread-divider"]');
    if (target === null) {
      jumpToEnd();
      return;
    }
    target.scrollIntoView({ block: linked === null ? "start" : "center" });
    measure();
  });
  useLayoutEffect(() => {
    open();
  }, []);

  const grown = useEffectEvent(() => {
    const scroller = scrollerRef.current;
    if (scroller !== null && heldFromEnd.current !== null) {
      scroller.scrollTop = scroller.scrollHeight - heldFromEnd.current;
      heldFromEnd.current = null;
      measure();
    } else if (sticks.current) {
      jumpToEnd();
    }
  });
  const shape = `${firstKey}:${lastKey}`;
  const drawn = useRef(shape);
  useLayoutEffect(() => {
    if (drawn.current !== shape) {
      drawn.current = shape;
      grown();
    }
  }, [shape]);

  const sent = useEffectEvent(jumpToEnd);
  const sentAt = useRef(lastQueuedAt);
  useLayoutEffect(() => {
    if (lastQueuedAt !== null && (sentAt.current === null || lastQueuedAt > sentAt.current)) {
      sentAt.current = lastQueuedAt;
      sent();
    }
  }, [lastQueuedAt]);

  return {
    scrollerRef,
    atBottom,
    onScroll: measure,
    holdPosition: () => {
      const scroller = scrollerRef.current;
      heldFromEnd.current = scroller === null ? null : scroller.scrollHeight - scroller.scrollTop;
    },
  };
}
