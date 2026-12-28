import {
  defaultRangeExtractor,
  elementScroll,
  type Range,
  useVirtualizer,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { type RefObject, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from "react";
import {
  HISTORY_END_THRESHOLD_PX,
  HISTORY_LOAD_MARGIN_ROWS,
  HISTORY_ROW_ESTIMATE_PX,
  MESSAGE_HIGHLIGHT_MS,
  USER_SCROLL_WINDOW_MS,
} from "@/constants/chat";
import { carriedFiles } from "@/lib/conversation-files";
import { focusPermalink } from "@/lib/focus";
import { withPlayingRow } from "@/lib/media";
import { type HistoryRow, type OpeningRow, openingRow, type Prepend, prependOf, resizedByTrim } from "@/lib/messages";
import { usePlaybackStore } from "@/lib/playback";
import { isAtBottom, type Stand, standOf, stillPinned } from "@/lib/scroll";

interface ScrollOptions {
  rows: readonly HistoryRow[];
  // The message at which a permalink opens the history.
  anchorId: string | null;
  // Whether that message takes focus without motion: not when the permalink is a reply's, which takes it in the thread.
  focusAnchor: boolean;
  hasOlder: boolean;
  atEnd: boolean;
  idle: boolean;
  // How many times the range from the end that `showLatest` requested has arrived.
  landed: number;
  loadOlder: () => void;
  loadNewer: () => void;
  showLatest: () => void;
  // The person has moved the history themselves.
  onUserScroll: () => void;
}

interface HistoryScroll {
  scrollerRef: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  // The history is where it should be on opening; before that, scrolling loads nothing more and nobody reads.
  positioned: boolean;
  // The bottom end of what is loaded is visible.
  atBottom: boolean;
  // The linked message is still highlighted.
  highlighted: boolean;
  // To the end of the conversation: if what is loaded ends earlier, the range from the end comes first.
  jumpToEnd: () => void;
  // Brings the message at this row into view.
  goToMessage: (index: number) => void;
  onScroll: () => void;
}

// The keys with which someone scrolls the history; Tab and the keys of the menus are not among them.
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

// Whether the end is in view and is the real one: every row from the view to the end is in the document and with that
// measured. The last one alone does not tell: a row that plays stays in the document wherever the view is. The virtualizer
// has the measured heights before the document does.
function isAtMeasuredEnd(history: Virtualizer<HTMLDivElement, Element>, scroller: HTMLElement): boolean {
  const { range } = history;
  return (
    range !== null &&
    range.endIndex + HISTORY_LOAD_MARGIN_ROWS >= history.options.count - 1 &&
    history.getTotalSize() - scroller.scrollTop - scroller.clientHeight <= HISTORY_END_THRESHOLD_PX
  );
}

// The position of the history: it opens at its spot, keeps it when more is loaded at one end and a page is dropped at
// the other, and follows new messages at the bottom end. The virtualizer does the calculating (`anchorTo`,
// `followOnAppend`): when rows come or go at an edge, it holds on to the row at the top of the view, with the heights
// it knew before the change.
export function useHistoryScroll(options: ScrollOptions): HistoryScroll {
  const { rows, anchorId, focusAnchor, hasOlder, atEnd, idle, landed, loadOlder, loadNewer, showLatest, onUserScroll } =
    options;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const count = rows.length;
  const [opening] = useState(() => openingRow(rows, anchorId));
  // Fixed on opening as well: closing the thread later does not move focus to the history.
  const [focusOpening] = useState(focusAnchor);
  const [positioned, setPositioned] = useState(false);
  const [atBottom, setAtBottom] = useState(false);
  const [highlighted, setHighlighted] = useState(opening?.align === "center");
  // Where the view stands while it is pinned to the end, otherwise null. Pinned, it stays there if its height changes
  // (the composer grows) or a message comes, until something moves it up.
  const pinned = useRef<Stand | null>(null);
  // The view was sent to a message (on opening, for an edit), and since then neither has the person scrolled nor has it
  // followed the end. On its way there it may pass an end that is none, because the rows still have their assumed
  // heights: meanwhile, only the real end pins it.
  const atMessage = useRef(false);
  // Where the view stood when the virtualizer last put it somewhere or the browser last reported it.
  const seen = useRef<Stand | null>(null);
  // For between two scroll events: whether the view is pinned, although the next event is yet to come.
  const checkPin = useCallback((history: Virtualizer<HTMLDivElement, Element>) => {
    const scroller = scrollerRef.current;
    if (scroller !== null && atMessage.current) {
      // A view whose end came into it only by getting higher stays where it is.
      if (scroller.clientHeight === seen.current?.height && isAtMeasuredEnd(history, scroller)) {
        pinned.current ??= standOf(scroller);
      }
    } else if (scroller !== null && pinned.current !== null) {
      pinned.current = stillPinned(pinned.current, scroller);
    }
    return pinned.current !== null;
  }, []);
  // Up to which requested range from the end the view has already followed.
  const followed = useRef(landed);
  // The range from the end is there, but the view is still at its old place: until it arrives at the bottom, scrolling
  // loads nothing more. From the old place, scrolling would consider the start of the new range reached and fetch older
  // messages.
  const settling = useRef(false);
  const lastUserInput = useRef(Number.NEGATIVE_INFINITY);
  // The rows whose height has been measured at least once.
  const measured = useRef(new Set<VirtualItem["key"]>());
  // The first row and whatever was put in front of it at the last load.
  const edge = useRef<{ first: HistoryRow | null; prepend: Prepend | null }>({ first: null, prepend: null });
  // The rows of the last render: against them it shows what a dropped page changed.
  const shown = useRef(rows);

  const playingFile = usePlaybackStore((state) => state.fileId);
  const playingRow =
    playingFile === null
      ? -1
      : rows.findIndex(
          (row) => row.kind === "message" && carriedFiles(row.message).some((file) => file.id === playingFile),
        );

  const rangeExtractor = useCallback(
    (range: Range) => withPlayingRow(defaultRangeExtractor(range), playingRow),
    [playingRow],
  );

  const virtualizer = useVirtualizer({
    count,
    rangeExtractor,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => HISTORY_ROW_ESTIMATE_PX,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: HISTORY_LOAD_MARGIN_ROWS,
    paddingEnd: 12,
    anchorTo: "end",
    // Only what makes the range reach the end of the conversation: new messages, or the page that completes a jump to
    // the end that arrived a message short. Whoever reaches the bottom of a range that stops earlier reads the page that
    // comes from where they are, like in a thread.
    followOnAppend: atEnd,
    scrollEndThreshold: HISTORY_END_THRESHOLD_PX,
    // The virtualizer's own steps take a pinned view along: to the end, or by what changed above the view. On the way to
    // a message they only do while they lead to the end as well.
    scrollToFn: (offset, scrollOptions, instance) => {
      checkPin(instance);
      elementScroll(offset, scrollOptions, instance);
      if (instance.scrollElement === null) {
        return;
      }
      seen.current = standOf(instance.scrollElement);
      if (pinned.current !== null) {
        pinned.current = !atMessage.current || isAtBottom(instance.scrollElement) ? seen.current : null;
      }
    },
  });

  const goToEnd = useCallback(() => {
    atMessage.current = false;
    virtualizer.scrollToEnd();
    pinned.current = scrollerRef.current === null ? null : standOf(scrollerRef.current);
  }, [virtualizer]);
  const goToMessage = useCallback(
    (index: number, align: OpeningRow["align"] | "auto" = "auto") => {
      atMessage.current = true;
      virtualizer.scrollToIndex(index, { align });
    },
    [virtualizer],
  );

  // Before the rows are mounted: the virtualizer already measures new ones while React puts them into the document,
  // that is, before any other effect.
  useInsertionEffect(() => {
    const former = shown.current;
    shown.current = rows;
    const first = rows[0] ?? null;
    if (first?.key === edge.current.first?.key && rows.length >= former.length) {
      return;
    }
    if (first?.key !== edge.current.first?.key) {
      // The row a dropped page left as the first gains date and header: its next height counts like a first one.
      const resized = resizedByTrim(former, rows);
      if (resized !== null) {
        measured.current.delete(resized);
      }
      edge.current = { first, prepend: prependOf(edge.current.first, rows) };
    }
    // Rows are gone: so are their heights, here and in the virtualizer, which keeps them by key for as long as it
    // lives. A row that comes back is measured anew.
    const kept = new Set<VirtualItem["key"]>(rows.map((row) => row.key));
    for (const key of measured.current) {
      if (!kept.has(key)) {
        measured.current.delete(key);
      }
    }
    for (const key of virtualizer.itemSizeCache.keys()) {
      if (!kept.has(key)) {
        virtualizer.itemSizeCache.delete(key);
      }
    }
  });

  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current) {
      return;
    }
    opened.current = true;
    // When more is loaded at the top, whatever the person has in front of them stays put: the new rows get their
    // measured height, and the previous first row loses its date and header without anything below it moving.
    // Otherwise, whatever the virtualizer would do by itself applies.
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
      const fresh = !measured.current.has(item.key);
      measured.current.add(item.key);
      const { prepend } = edge.current;
      if (prepend !== null && item.key === prepend.resized) {
        edge.current.prepend = { ...prepend, resized: null };
        return true;
      }
      if (prepend !== null && fresh && item.index < prepend.count) {
        return true;
      }
      const offset = instance.scrollOffset ?? 0;
      return fresh ? item.start < offset : item.end <= offset && instance.scrollDirection !== "backward";
    };
    if (opening === null) {
      goToEnd();
    } else {
      goToMessage(opening.index, opening.align);
    }
  }, [virtualizer, opening, goToEnd, goToMessage]);

  // The virtualizer follows only from where the browser last reported the view. In a quick run of messages that is
  // several of them behind, and what it still follows it drops if the view gets higher meanwhile (the composer goes back
  // to one line), which it takes for the person's scrolling, or after five seconds without a pause. A pinned view
  // therefore goes along with every new message from here. The last row alone would miss messages in front of one that
  // is still waiting to be sent.
  const change = `${rows.at(-1)?.key}:${count}`;
  const followedChange = useRef(change);
  // Without dependencies: rows that turn out lower than assumed move the view up as well, and only right after such a
  // render is it still at the end.
  useLayoutEffect(() => {
    const isPinned = checkPin(virtualizer);
    const scroller = scrollerRef.current;
    if (change === followedChange.current || scroller === null) {
      return;
    }
    followedChange.current = change;
    if (atEnd && isPinned) {
      goToEnd();
    } else if (!isAtBottom(scroller)) {
      // A page below a range that stops earlier, for example: the person reads on from where they are.
      pinned.current = null;
    }
  });

  const items = virtualizer.getVirtualItems();
  // Without the row that plays outside of the view: it says nothing about how close the view is to an edge.
  const { range } = virtualizer;
  const firstIndex = Math.max((range?.startIndex ?? 0) - HISTORY_LOAD_MARGIN_ROWS, 0);
  const lastIndex =
    items.length === 0 || range === null ? -1 : Math.min(range.endIndex + HISTORY_LOAD_MARGIN_ROWS, count - 1);
  const openingShown = opening === null || items.some((item) => item.index === opening.index);

  // Without dependencies: the virtualizer keeps its position outside of React, and the position is settled only after
  // scrolling and measuring. As an effect dependency, a change would be lost as soon as React discards a render without
  // changed state; this effect therefore reads it again after every render.
  useEffect(() => {
    const bottom = count === 0 || virtualizer.isAtEnd();
    if (!positioned) {
      if (count === 0 || (opening === null ? bottom : openingShown)) {
        setAtBottom(bottom);
        setPositioned(true);
      }
      return;
    }
    // When the view follows a new message, the virtualizer has moved the element already but learns its new position only
    // from the scroll event. Until then the element decides: otherwise every message would take the view away from the
    // end and back, two more renders each, and a quick run of messages on a slow device would hit React's limit for
    // nested updates and take the whole conversation down.
    const scroller = scrollerRef.current;
    const shownAtBottom = bottom || (atBottom && scroller !== null && isAtBottom(scroller));
    if (shownAtBottom !== atBottom) {
      setAtBottom(shownAtBottom);
    }
    if (landed !== followed.current) {
      // The effect below scrolls to the end right away.
      return;
    }
    if (settling.current) {
      if (!bottom) {
        return;
      }
      settling.current = false;
    }
    // One fetch after the other: the second would abort the first.
    if (idle && hasOlder && firstIndex <= HISTORY_LOAD_MARGIN_ROWS) {
      loadOlder();
    } else if (idle && !atEnd && lastIndex >= count - 1 - HISTORY_LOAD_MARGIN_ROWS) {
      loadNewer();
    }
  });

  // The requested range from the end is in place: now to the end. If its fetch fails, nothing is left behind that jumps
  // later.
  useEffect(() => {
    if (landed !== followed.current) {
      followed.current = landed;
      settling.current = true;
      goToEnd();
    }
  }, [landed, goToEnd]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (checkPin(virtualizer)) {
        goToEnd();
      }
    });
    observer.observe(scroller);
    // Wheel, finger, scroll key or grabbing the scrollbar: whatever scrolls shortly afterwards was moved by the person
    // and not by the view itself.
    const onUserInput = () => {
      lastUserInput.current = performance.now();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) {
        onUserInput();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      // The scrollbar belongs to the history itself; a click on a message scrolls nothing.
      if (event.target === scroller) {
        onUserInput();
      }
    };
    scroller.addEventListener("wheel", onUserInput, { passive: true });
    scroller.addEventListener("touchmove", onUserInput, { passive: true });
    scroller.addEventListener("keydown", onKeyDown);
    scroller.addEventListener("pointerdown", onPointerDown);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("wheel", onUserInput);
      scroller.removeEventListener("touchmove", onUserInput);
      scroller.removeEventListener("keydown", onKeyDown);
      scroller.removeEventListener("pointerdown", onPointerDown);
    };
  }, [virtualizer, checkPin, goToEnd]);

  // Once the history is at the permalink's message: without motion, focus shows where it is.
  useEffect(() => {
    if (positioned && focusOpening && opening?.align === "center") {
      const row = scrollerRef.current?.querySelector<HTMLElement>('[data-anchor="true"]');
      if (row !== null && row !== undefined) {
        focusPermalink(row);
      }
    }
  }, [positioned, focusOpening, opening]);

  useEffect(() => {
    if (!highlighted) {
      return;
    }
    const timer = window.setTimeout(() => setHighlighted(false), MESSAGE_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlighted]);

  const jumpToEnd = useCallback(() => {
    if (atEnd) {
      goToEnd();
    } else {
      showLatest();
    }
  }, [atEnd, goToEnd, showLatest]);

  const onScroll = useCallback(() => {
    // From the element: React hands out the event before the virtualizer has taken over the new position. After a jump
    // with this one event, such as to a message whose edit begins, the view would still count as pinned and go back to
    // the end as soon as the composer changes its height.
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const from = atEnd && !atMessage.current ? pinned.current : null;
    // Otherwise the event reports a step of the virtualizer, whatever the person did meanwhile: a wheel may still be
    // running out when the view is sent to a message.
    const moved = scroller.scrollTop !== seen.current?.top;
    seen.current = standOf(scroller);
    const now = performance.now();
    if (now - lastUserInput.current < USER_SCROLL_WINDOW_MS) {
      // A drag scrolls for longer than the window after the input: every movement extends the window.
      lastUserInput.current = now;
      // Whoever scrolls themselves decides the position: nobody waits for the end anymore.
      settling.current = false;
      if (moved) {
        atMessage.current = false;
      }
      onUserScroll();
    }
    if (atMessage.current) {
      pinned.current = null;
      checkPin(virtualizer);
    } else {
      // In a quick run the next message is often below the view by the time of the event: a pinned view stays pinned.
      pinned.current = stillPinned(from, scroller);
    }
  }, [virtualizer, atEnd, checkPin, onUserScroll]);

  return { scrollerRef, virtualizer, positioned, atBottom, highlighted, jumpToEnd, goToMessage, onScroll };
}
