import { useVirtualizer, type VirtualItem, type Virtualizer } from "@tanstack/react-virtual";
import { type RefObject, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from "react";
import {
  HISTORY_END_THRESHOLD_PX,
  HISTORY_LOAD_MARGIN_ROWS,
  HISTORY_ROW_ESTIMATE_PX,
  MESSAGE_HIGHLIGHT_MS,
  USER_SCROLL_WINDOW_MS,
} from "@/constants/chat";
import { type HistoryRow, openingRow, type Prepend, prependOf } from "@/lib/messages";

interface ScrollOptions {
  rows: readonly HistoryRow[];
  // Die Nachricht, an der ein Permalink den Verlauf öffnet.
  anchorId: string | null;
  hasOlder: boolean;
  atEnd: boolean;
  idle: boolean;
  // Wie oft der Ausschnitt vom Ende angekommen ist, den `showLatest` bestellt hat.
  landed: number;
  loadOlder: () => void;
  loadNewer: () => void;
  showLatest: () => void;
  // Die Person hat den Verlauf selbst bewegt.
  onUserScroll: () => void;
}

interface HistoryScroll {
  scrollerRef: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  // Der Verlauf steht, wo er beim Öffnen stehen soll; vorher lädt das Rollen nichts nach und liest niemand.
  positioned: boolean;
  // Das untere Ende des Geladenen ist zu sehen.
  atBottom: boolean;
  // Die verlinkte Nachricht ist noch hervorgehoben.
  highlighted: boolean;
  // Ans Ende der Konversation: Endet das Geladene vorher, kommt erst der Ausschnitt vom Ende.
  jumpToEnd: () => void;
  onScroll: () => void;
}

// Die Tasten, mit denen jemand den Verlauf rollt; Tab und die Tasten der Menüs gehören nicht dazu.
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

// Die Lage des Verlaufs: Er öffnet an seiner Stelle, behält sie, wenn oben nachgeladen wird, und folgt am unteren Ende neuen Nachrichten. Das Rechnen übernimmt der Virtualizer (`anchorTo`, `followOnAppend`).
export function useHistoryScroll(options: ScrollOptions): HistoryScroll {
  const { rows, anchorId, hasOlder, atEnd, idle, landed, loadOlder, loadNewer, showLatest, onUserScroll } = options;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const count = rows.length;
  const [opening] = useState(() => openingRow(rows, anchorId));
  const [positioned, setPositioned] = useState(false);
  const [atBottom, setAtBottom] = useState(false);
  const [highlighted, setHighlighted] = useState(opening?.align === "center");
  // Ob die Ansicht am Ende hing, als zuletzt gerollt wurde: Ändert sich ihre Höhe (das Eingabefeld wächst), bleibt sie dort.
  const pinned = useRef(false);
  // Bis zu welchem bestellten Ausschnitt vom Ende die Ansicht schon gefolgt ist.
  const followed = useRef(landed);
  // Der Ausschnitt vom Ende ist da, die Ansicht steht aber noch am alten Platz: Bis sie unten ankommt, lädt das Rollen nichts nach. Vom alten Platz aus hielte es den Anfang des neuen Ausschnitts für erreicht und holte Älteres.
  const settling = useRef(false);
  const lastUserInput = useRef(Number.NEGATIVE_INFINITY);
  // Die Zeilen, deren Höhe schon einmal gemessen wurde.
  const measured = useRef(new Set<VirtualItem["key"]>());
  // Die erste Zeile und was beim letzten Nachladen vor sie getreten ist.
  const edge = useRef<{ first: HistoryRow | null; prepend: Prepend | null }>({ first: null, prepend: null });

  // Vor dem Einhängen der Zeilen: Der Virtualizer misst neue schon, während React sie ins Dokument setzt, also vor jedem anderen Effekt.
  useInsertionEffect(() => {
    const first = rows[0] ?? null;
    if (first?.key !== edge.current.first?.key) {
      edge.current = { first, prepend: prependOf(edge.current.first, rows) };
    }
  });

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => HISTORY_ROW_ESTIMATE_PX,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: HISTORY_LOAD_MARGIN_ROWS,
    paddingEnd: 12,
    anchorTo: "end",
    followOnAppend: true,
    scrollEndThreshold: HISTORY_END_THRESHOLD_PX,
  });

  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current) {
      return;
    }
    opened.current = true;
    // Wird oben nachgeladen, bleibt stehen, was die Person vor sich hat: Die neuen Zeilen bekommen ihre gemessene Höhe, und die bisher erste verliert Datum und Kopf, ohne dass darunter etwas rückt. Sonst gilt, was der Virtualizer von sich aus täte.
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
      virtualizer.scrollToEnd();
    } else {
      virtualizer.scrollToIndex(opening.index, { align: opening.align });
    }
  }, [virtualizer, opening]);

  const items = virtualizer.getVirtualItems();
  const firstIndex = items[0]?.index ?? 0;
  const lastIndex = items.at(-1)?.index ?? -1;
  const openingShown = opening === null || items.some((item) => item.index === opening.index);

  // Ohne Abhängigkeiten: Der Virtualizer führt seine Lage außerhalb von React, und sie steht erst nach dem Rollen und Messen fest. Als Abhängigkeit eines Effekts ginge eine Änderung verloren, sobald React ein Zeichnen ohne geänderten Zustand verwirft; deshalb liest dieser Effekt sie nach jedem Zeichnen neu.
  useEffect(() => {
    const bottom = count === 0 || virtualizer.isAtEnd();
    if (!positioned) {
      if (count === 0 || (opening === null ? bottom : openingShown)) {
        pinned.current = bottom;
        setAtBottom(bottom);
        setPositioned(true);
      }
      return;
    }
    setAtBottom(bottom);
    if (landed !== followed.current) {
      // Der Effekt darunter rollt gleich ans Ende.
      return;
    }
    if (settling.current) {
      if (!bottom) {
        return;
      }
      settling.current = false;
    }
    // Ein Abruf nach dem anderen: Der zweite bräche den ersten ab.
    if (idle && hasOlder && firstIndex <= HISTORY_LOAD_MARGIN_ROWS) {
      loadOlder();
    } else if (idle && !atEnd && lastIndex >= count - 1 - HISTORY_LOAD_MARGIN_ROWS) {
      loadNewer();
    }
  });

  // Der bestellte Ausschnitt vom Ende steht da: jetzt ans Ende. Scheitert sein Abruf, bleibt nichts zurück, das später springt.
  useEffect(() => {
    if (landed !== followed.current) {
      followed.current = landed;
      settling.current = true;
      virtualizer.scrollToEnd();
    }
  }, [landed, virtualizer]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (pinned.current) {
        virtualizer.scrollToEnd();
      }
    });
    observer.observe(scroller);
    // Rad, Finger, Rolltaste oder Griff zum Rollbalken: Was kurz darauf rollt, hat die Person bewegt und nicht die Ansicht selbst.
    const onUserInput = () => {
      lastUserInput.current = performance.now();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) {
        onUserInput();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      // Der Rollbalken gehört zum Verlauf selbst; ein Klick auf eine Nachricht rollt nichts.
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
  }, [virtualizer]);

  useEffect(() => {
    if (!highlighted) {
      return;
    }
    const timer = window.setTimeout(() => setHighlighted(false), MESSAGE_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlighted]);

  const jumpToEnd = useCallback(() => {
    if (atEnd) {
      virtualizer.scrollToEnd();
    } else {
      showLatest();
    }
  }, [atEnd, virtualizer, showLatest]);

  const onScroll = useCallback(() => {
    pinned.current = virtualizer.isAtEnd();
    const now = performance.now();
    if (now - lastUserInput.current < USER_SCROLL_WINDOW_MS) {
      // Wer zieht, rollt länger, als die Eingabe zurückliegt: Jede Bewegung verlängert die Frist.
      lastUserInput.current = now;
      // Wer selbst rollt, bestimmt den Platz: Auf das Ende wartet niemand mehr.
      settling.current = false;
      onUserScroll();
    }
  }, [virtualizer, onUserScroll]);

  return { scrollerRef, virtualizer, positioned, atBottom, highlighted, jumpToEnd, onScroll };
}
