import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { HISTORY_END_THRESHOLD_PX } from "@/constants/chat";

interface ThreadScrollOptions {
  // The keys of the first and the last row and how many rows there are: if they change, rows were added or removed.
  // The last key alone would miss replies loaded in front of one that is still waiting to be sent.
  firstKey: string | null;
  lastKey: string | null;
  count: number;
  // When something was last submitted: whoever sends keeps reading at the end.
  lastQueuedAt: string | null;
  // The reply at which a permalink opens the thread.
  anchorId: string | null;
  // What is loaded reaches the latest reply.
  atEnd: boolean;
  // No fetch is running and none has failed: reaching the end of what is loaded loads more.
  idle: boolean;
  loadNewer: () => void;
  // A jump to the end is on its way.
  jumping: boolean;
  // How many times the slice from the end that `showLatest` requested has arrived.
  landed: number;
  showLatest: () => void;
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
  const { firstKey, lastKey, count, lastQueuedAt, anchorId, atEnd, idle, loadNewer, jumping, landed, showLatest } =
    options;
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Whatever is read from the DOM is kept in state: other hooks' effects depend on it. Not at the bottom until the
  // thread is where it opens: nobody has read to the end before that.
  const [atBottom, setAtBottom] = useState(false);
  // The person follows what is added at the end: they are at the end of the thread or were brought there. Reaching
  // the end of a slice that stops earlier by scrolling does not make them follow.
  const sticks = useRef(false);
  const heldFromEnd = useRef<number | null>(null);
  const shape = `${firstKey}:${lastKey}:${count}`;
  // A jump to the end that needs the slice from there: the rows shown and the count of arrivals when it was asked
  // for, and whether its fetch has been seen running.
  const jump = useRef<{ from: string; since: number; started: boolean } | null>(null);

  const measure = () => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const bottom = isAtBottom(scroller);
    sticks.current = bottom && (atEnd || sticks.current);
    setAtBottom(bottom);
  };

  const toBottom = () => {
    const scroller = scrollerRef.current;
    if (scroller !== null) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    sticks.current = true;
    setAtBottom(true);
  };

  const jumpToEnd = () => {
    if (atEnd) {
      toBottom();
      return;
    }
    jump.current = { from: shape, since: landed, started: false };
    showLatest();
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
    if (heldFromEnd.current !== null) {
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
  const drawn = useRef(shape);
  useLayoutEffect(() => {
    if (drawn.current !== shape) {
      drawn.current = shape;
      grown();
    }
  }, [shape]);

  // Without dependencies: that the slice from the end has arrived and that its rows are in the document reach this
  // hook in two renders, in either order. After both, the view goes to its end, even if a reply that came in between
  // is still missing there: the effect below loads it, and the view follows. A jump that failed is given up.
  useLayoutEffect(() => {
    const asked = jump.current;
    if (asked === null) {
      return;
    }
    if (landed === asked.since) {
      if (jumping) {
        asked.started = true;
      } else if (asked.started) {
        jump.current = null;
      }
    } else if (shape !== asked.from || atEnd) {
      jump.current = null;
      heldFromEnd.current = null;
      toBottom();
    }
  });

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
    if (scroller !== null && idle && !atEnd && jump.current === null && isAtBottom(scroller)) {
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
