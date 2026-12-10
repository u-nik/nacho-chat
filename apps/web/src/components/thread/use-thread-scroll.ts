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
  // Older replies may still come: they are being fetched, or a fetch waits for the network.
  olderPending: boolean;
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
  // Before loading older replies, also again after they failed: the reading position stays put when they are added.
  holdPosition: () => void;
  // To the latest reply: if what is loaded ends earlier, the slice from the end comes first.
  jumpToEnd: () => void;
}

function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
}

// Where the lower edge of a row is in what is loaded, however far the view is scrolled.
function edgeOf(scroller: HTMLElement, row: Element): number {
  return row.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

// Scrolling in a thread. It opens at the linked reply, otherwise at the "New" divider, otherwise at the end. Whoever
// is at the end of the thread stays there when replies are added; whoever reaches the end of a slice that stops
// earlier (opened at a linked reply) gets the next replies below and reads on from where they are.
export function useThreadScroll(options: ThreadScrollOptions): ThreadScroll {
  const {
    firstKey,
    lastKey,
    count,
    lastQueuedAt,
    anchorId,
    atEnd,
    idle,
    loadNewer,
    olderPending,
    jumping,
    landed,
    showLatest,
  } = options;
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Whatever is read from the DOM is kept in state: other hooks' effects depend on it. Not at the bottom until the
  // thread is where it opens: nobody has read to the end before that.
  const [atBottom, setAtBottom] = useState(false);
  // The person follows what is added at the end: they are at the end of the thread or were brought there. Reaching
  // the end of a slice that stops earlier by scrolling does not make them follow.
  const sticks = useRef(false);
  // The first row there was when older replies were asked for, and where its lower edge was: what is added above it
  // moves the view by as much, wherever the person reads by then and whatever happens at the end meanwhile. Until
  // then the browser's own scroll anchoring is off, or it would make up for the same rows a second time.
  const held = useRef<{ row: Element; key: string | null; edge: number } | null>(null);
  const release = () => {
    held.current = null;
    scrollerRef.current?.style.removeProperty("overflow-anchor");
  };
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
    const hold = held.current;
    if (hold !== null && (firstKey !== hold.key || !hold.row.isConnected || !olderPending)) {
      // Rows came in front of the held one, or the slice was replaced, or the load ended without rows.
      const added = firstKey !== hold.key && hold.row.isConnected;
      // Less than a pixel is what measuring leaves, not something that was added.
      const moved = added ? edgeOf(scroller, hold.row) - hold.edge : 0;
      release();
      if (Math.abs(moved) >= 1) {
        scroller.scrollTop += moved;
      }
    }
    if (sticks.current) {
      toBottom();
    } else {
      // The view stays: after older replies above it by what they added, after replies below it as it is, and its
      // end is then no longer that of what is loaded.
      measure();
    }
  });
  // Older replies that never came (the load failed or was called off) leave nothing held behind. In the commit in which
  // they land, the first key is no longer the held one: `grown` applies the hold there.
  const olderEnded = useEffectEvent(() => {
    if (held.current !== null && held.current.key === firstKey) {
      release();
    }
  });
  useLayoutEffect(() => {
    if (!olderPending) {
      olderEnded();
    }
  }, [olderPending]);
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

  // The scroller changes its size without scrolling (a taller window, a composer that grows or shrinks): whoever
  // follows the end stays there, and for everyone else what comes into view counts, so the effect below loads on when
  // the end of what is loaded appears.
  const resized = useEffectEvent(() => {
    if (sticks.current) {
      toBottom();
    } else {
      measure();
    }
  });
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const observer = new ResizeObserver(() => resized());
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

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
      const row = scroller?.querySelector('[data-testid="thread-replies"] > li') ?? null;
      if (scroller === null || row === null) {
        return;
      }
      held.current = { row, key: firstKey, edge: edgeOf(scroller, row) };
      scroller.style.setProperty("overflow-anchor", "none");
    },
    jumpToEnd,
  };
}
