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
  // The list of the replies, one element per row.
  listRef: RefObject<HTMLOListElement | null>;
  // The end of what is loaded is visible.
  atBottom: boolean;
  onScroll: () => void;
  // Before loading more, also again after a load failed: the reading position stays put when replies are added at one
  // end and, at the limit of what stays loaded, dropped at the other.
  holdPosition: () => void;
  // To the latest reply: if what is loaded ends earlier, the slice from the end comes first.
  jumpToEnd: () => void;
}

function isAtBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX;
}

// The reply a position hangs on, and where it stood in the view.
interface Hold {
  messageId: string;
  top: number;
}

// The first reply that is not above the view. The date above a reply comes and goes with its neighbors, the reply
// itself stays; the distance from either end does not, once a page can go there.
function topReply(scroller: HTMLElement, list: HTMLElement): Hold | null {
  const edge = scroller.getBoundingClientRect().top;
  for (const row of list.children) {
    if (row.getBoundingClientRect().bottom <= edge) {
      continue;
    }
    const reply = row.querySelector<HTMLElement>("[data-message-id]");
    const messageId = reply?.dataset.messageId;
    if (reply !== null && reply !== undefined && messageId !== undefined) {
      return { messageId, top: reply.getBoundingClientRect().top - edge };
    }
  }
  return null;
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
  const listRef = useRef<HTMLOListElement>(null);
  // Whatever is read from the DOM is kept in state: other hooks' effects depend on it. Not at the bottom until the
  // thread is where it opens: nobody has read to the end before that.
  const [atBottom, setAtBottom] = useState(false);
  // The person follows what is added at the end: they are at the end of the thread or were brought there. Reaching
  // the end of a slice that stops earlier by scrolling does not make them follow.
  const sticks = useRef(false);
  // What the position hangs on while more is loading, until its rows are there; null if nothing holds it. Whatever
  // happens at the end meanwhile (a new reply, a message sent) keeps it for the rows the load still brings.
  const held = useRef<Hold | null>(null);
  const shape = `${firstKey}:${lastKey}:${count}`;
  // A jump to the end that needs the slice from there: the rows shown and the count of arrivals when it was asked
  // for, and whether its fetch has been seen running.
  const jump = useRef<{ from: string; since: number; started: boolean } | null>(null);

  const hold = () => {
    const scroller = scrollerRef.current;
    const list = listRef.current;
    held.current = scroller === null || list === null ? null : topReply(scroller, list);
  };

  const measure = () => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const bottom = isAtBottom(scroller);
    sticks.current = bottom && (atEnd || sticks.current);
    setAtBottom(bottom);
    if (sticks.current) {
      held.current = null;
    } else if (held.current !== null) {
      // Whoever scrolls while more is loading decides the position: it is held from where they are now.
      hold();
    }
  };

  const toBottom = () => {
    const scroller = scrollerRef.current;
    if (scroller !== null) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    held.current = null;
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
    const hung = held.current;
    if (hung !== null) {
      // The reply it hangs on is gone only if the slice was replaced; then there is no place to keep.
      const reply = listRef.current?.querySelector(`[data-message-id="${CSS.escape(hung.messageId)}"]`) ?? null;
      if (reply === null) {
        held.current = null;
      } else {
        // Less than a pixel is what measuring leaves, not something that was added or dropped.
        const moved = reply.getBoundingClientRect().top - scroller.getBoundingClientRect().top - hung.top;
        if (Math.abs(moved) >= 1) {
          scroller.scrollTop += moved;
        }
        if (idle && !olderPending) {
          held.current = null;
        }
      }
      measure();
    } else if (sticks.current) {
      toBottom();
    } else {
      // The view stays: after older replies above it by what they added, after replies below it as it is, and its
      // end is then no longer that of what is loaded.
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
  // A load that ended without rows (it failed or was called off) leaves nothing held behind. Declared after the effect
  // above: in the commit in which rows land, `grown` applies the hold first.
  useLayoutEffect(() => {
    if (idle && !olderPending) {
      held.current = null;
    }
  }, [idle, olderPending]);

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

  // The visible area shrinks when the on-screen keyboard opens: whoever was at the end stays there.
  const resized = useEffectEvent(() => {
    if (sticks.current) {
      jumpToEnd();
    }
  });
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const observer = new ResizeObserver(() => resized());
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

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
      if (!sticks.current) {
        // Whoever reads on from here keeps their place, also when the page that comes drops one at the top.
        hold();
      }
      loadNewer();
    }
  });

  return { scrollerRef, listRef, atBottom, onScroll: measure, holdPosition: hold, jumpToEnd };
}
