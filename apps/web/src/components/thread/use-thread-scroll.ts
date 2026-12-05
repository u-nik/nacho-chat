import { type RefObject, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { HISTORY_END_THRESHOLD_PX } from "@/constants/chat";

interface ThreadScrollOptions {
  // Die Schlüssel der ersten und der letzten Zeile: Ändert sich der erste, kam oben etwas dazu, ändert sich der letzte, unten.
  firstKey: string | null;
  lastKey: string | null;
  // Wann zuletzt etwas abgeschickt wurde: Wer sendet, liest am Ende weiter.
  lastQueuedAt: string | null;
  // Die Antwort, an der ein Permalink den Thread öffnet.
  anchorId: string | null;
}

interface ThreadScroll {
  scrollerRef: RefObject<HTMLDivElement | null>;
  // Das Ende der Antworten ist zu sehen.
  atBottom: boolean;
  onScroll: () => void;
  // Vor dem Nachladen nach oben: Die Leseposition bleibt stehen, wenn die älteren Antworten dazukommen.
  holdPosition: () => void;
}

// Das Rollen in einem Thread. Er öffnet an der verlinkten Antwort, sonst am Trenner „Neu“, sonst am Ende; wer am Ende steht, bleibt dort, wenn Antworten dazukommen.
export function useThreadScroll({ firstKey, lastKey, lastQueuedAt, anchorId }: ThreadScrollOptions): ThreadScroll {
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Was aus dem DOM gelesen wird, steht im State: Effekte anderer Hooks hängen daran.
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
