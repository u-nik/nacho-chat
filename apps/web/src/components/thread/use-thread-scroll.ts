import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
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
  // What is loaded reaches the latest reply.
  atEnd: boolean;
  // No fetch is running and none has failed: reaching the end of what is loaded loads more.
  idle: boolean;
  loadNewer: () => void;
  // Sets the slice to the end of the thread and tells whether it got there.
  showLatest: () => Promise<boolean>;
}

interface ThreadScroll {
  scrollerRef: RefObject<HTMLDivElement | null>;
  // The end of what is loaded is visible.
  atBottom: boolean;
  onScroll: () => void;
  // Before loading more at the top: the reading position stays put when the older replies are added.
  holdPosition: () => void;
  // To the latest reply: if what is loaded ends earlier, the slice from the end comes first.
  jumpToEnd: () => void;
}

function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
}

// Scrolling in a thread. It opens at the linked reply, otherwise at the "New" divider, otherwise at the end. Whoever
// is at the end of the thread stays there when replies are added; whoever reaches the end of a slice that stops
// earlier (opened at a linked reply) gets the next replies below and reads on from where they are.
export function useThreadScroll(options: ThreadScrollOptions): ThreadScroll {
  const { firstKey, lastKey, lastQueuedAt, anchorId, atEnd, idle, loadNewer, showLatest } = options;
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Whatever is read from the DOM is kept in state: other hooks' effects depend on it. Not at the bottom until the
  // thread is where it opens: nobody has read to the end before that.
  const [atBottom, setAtBottom] = useState(false);
  // The person is at the end of the thread and follows what is added there.
  const sticks = useRef(false);
  const heldFromEnd = useRef<number | null>(null);
  // The slice from the end is on its way: once it is in the document, the view goes to its end.
  const arriving = useRef(false);

  const measure = () => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const bottom = isAtBottom(scroller);
    sticks.current = bottom && atEnd;
    setAtBottom(bottom);
  };

  const toBottom = () => {
    const scroller = scrollerRef.current;
    if (scroller !== null) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    sticks.current = atEnd;
    setAtBottom(true);
  };

  const jumpToEnd = () => {
    if (atEnd) {
      toBottom();
      return;
    }
    arriving.current = true;
    void showLatest().then((landed) => {
      if (!landed) {
        arriving.current = false;
      }
    });
  };

  const open = useEffectEvent(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const linked = anchorId === null ? null : scroller.querySelector(`[data-message-id="${CSS.escape(anchorId)}"]`);
    const target = linked ?? scroller.querySelector('[data-testid="unread-divider"]');
    if (target === null) {
      toBottom();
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
    if (scroller === null) {
      return;
    }
    if (arriving.current && atEnd) {
      arriving.current = false;
      heldFromEnd.current = null;
      toBottom();
    } else if (heldFromEnd.current !== null) {
      scroller.scrollTop = scroller.scrollHeight - heldFromEnd.current;
      heldFromEnd.current = null;
      measure();
    } else if (sticks.current) {
      toBottom();
    } else {
      // Replies were added below what the person reads: the view stays, and its end is no longer that of what is
      // loaded.
      measure();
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

  // Without dependencies: where the view is does not live in React, so the effect reads it again after every render
  // instead of trusting a state from before the rows changed. The end of what is loaded is in view and the thread goes
  // on after it: the next replies load, one fetch after the other. That is also how a thread that reaches further than
  // what is loaded after an interruption catches up.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller !== null && idle && !atEnd && !arriving.current && isAtBottom(scroller)) {
      loadNewer();
    }
  });

  return {
    scrollerRef,
    atBottom,
    onScroll: measure,
    holdPosition: () => {
      const scroller = scrollerRef.current;
      heldFromEnd.current = scroller === null ? null : scroller.scrollHeight - scroller.scrollTop;
    },
    jumpToEnd,
  };
}
