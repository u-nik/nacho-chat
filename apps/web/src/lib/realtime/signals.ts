import {
  ACTIVITY_SIGNAL_INTERVAL_MS,
  ACTIVITY_WINDOW_MS,
  FOCUS_SIGNAL_DELAY_MS,
  FOCUS_SIGNAL_INTERVAL_MS,
  PRESENCE_WATCH_DELAY_MS,
  PRESENCE_WATCH_INTERVAL_MS,
  PRESENCE_WATCH_PACE_MS,
  TYPING_SIGNAL_INTERVAL_MS,
} from "../../constants/chat.ts";
import { LIMITS } from "../../constants/limits.ts";
import type { components } from "../api/schema";

type Schemas = components["schemas"];

// Was der Tab über die Verbindung sagt (die Schemas mit dem Suffix `Signal`): nur Flüchtiges, das niemand speichert.
export type Signal =
  | Schemas["ActivitySignal"]
  | Schemas["FocusSignal"]
  | Schemas["TypingSignal"]
  | Schemas["PresenceWatchSignal"];

type Send = (signal: Signal) => void;

export interface FocusTarget {
  spaceId: string;
  conversationId: string;
}

// Wo jemand tippt: im Eingabefeld einer Konversation oder eines Threads darin.
export interface TypingPlace extends FocusTarget {
  threadRootId: string | null;
}

export interface SignalTimers {
  now: () => number;
  // Ruft `run` einmal nach `ms`; die Rückgabe sagt es ab.
  after: (ms: number, run: () => void) => () => void;
}

const BROWSER_TIMERS: SignalTimers = {
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export interface Signals {
  // Die Verbindung steht (wieder): Der Server weiß von dieser nichts und erfährt alles neu.
  connected: (send: Send) => void;
  disconnected: () => void;
  // Die Person hat in diesem Tab etwas getan.
  active: () => void;
  // Welche Konversation vorn steht; null: keine.
  focus: (target: FocusTarget | null) => void;
  // Der Server hört für diesen Tab jetzt vielleicht andere Konversationen (ein Beitritt, ein Austritt, ein neuer Abgleich): Was vorn steht, erfährt er noch einmal, denn von einer Konversation, die er dem Tab noch nicht zurechnete, nahm er es nicht an.
  regrouped: () => void;
  typing: (place: TypingPlace, stopped: boolean) => void;
  // Der Status dieses Mitglieds wird gezeigt; die Rückgabe meldet es wieder ab.
  watch: (spaceId: string, memberId: string) => () => void;
}

function sameTarget(left: FocusTarget | null, right: FocusTarget | null): boolean {
  return left?.spaceId === right?.spaceId && left?.conversationId === right?.conversationId;
}

// Hält, was der Server über diesen Tab wissen soll, und sagt es ihm: sofort, wenn die Verbindung steht, sonst sobald sie steht. Wie oft etwas hinausgeht, begrenzt diese Stelle; der Server trennt, wer mehr sendet, als ein Mensch auslösen kann.
export function createSignals(timers: SignalTimers = BROWSER_TIMERS): Signals {
  let send: Send | null = null;
  let activeAt: number | null = null;
  let activitySentAt: number | null = null;
  let focused: FocusTarget | null = null;
  // Was der Server über diese Verbindung zuletzt erfahren hat; undefined: Er soll es noch einmal hören.
  let toldFocus: FocusTarget | null | undefined = null;
  let focusSentAt: number | null = null;
  let cancelFocus: (() => void) | null = null;
  let typed: { key: string; at: number } | null = null;
  // Je Space, wie oft jedes Mitglied gerade gezeigt wird. Der Server führt je Verbindung einen Space: den zuletzt gemeldeten.
  const watched = new Map<string, Map<string, number>>();
  let watchedSpace: string | null = null;
  let watchSentAt: number | null = null;
  // Wann die nächste Liste hinausgeht; null: Es ist keine geplant.
  let watchDueAt: number | null = null;
  let cancelWatch: (() => void) | null = null;

  const sendActivity = () => {
    const now = timers.now();
    if (send === null || activeAt === null || now - activeAt >= ACTIVITY_WINDOW_MS) {
      return;
    }
    if (activitySentAt !== null && now - activitySentAt < ACTIVITY_SIGNAL_INTERVAL_MS) {
      return;
    }
    // Eine neue Verbindung erfährt, wie lange die letzte Handlung her ist: Sonst zählte der Server die zehn Minuten von vorn. Was danach getan wird, erfährt er sofort und nicht erst nach der Pause zwischen zwei Meldungen: Bis dahin zählte er vom alten Zeitpunkt, und wer gerade tippt, gälte als abwesend.
    const idleSeconds = Math.floor((now - activeAt) / 1000);
    activitySentAt = idleSeconds > 0 ? null : now;
    send(idleSeconds > 0 ? { type: "activity", idleSeconds } : { type: "activity" });
  };

  const sendFocus = () => {
    cancelFocus = null;
    if (send === null || (toldFocus !== undefined && sameTarget(toldFocus, focused))) {
      return;
    }
    toldFocus = focused;
    focusSentAt = timers.now();
    send(focused === null ? { type: "focus" } : { type: "focus", ...focused });
  };

  // Was sich in einem Augenblick mehrfach ändert (ein Wechsel räumt erst ab und setzt dann neu), geht als ein Signal hinaus.
  const planFocus = () => {
    if (send === null || cancelFocus !== null) {
      return;
    }
    const since = focusSentAt === null ? Number.POSITIVE_INFINITY : timers.now() - focusSentAt;
    cancelFocus = timers.after(Math.max(FOCUS_SIGNAL_DELAY_MS, FOCUS_SIGNAL_INTERVAL_MS - since), sendFocus);
  };

  const sendWatch = () => {
    cancelWatch?.();
    cancelWatch = null;
    watchDueAt = null;
    const members = watchedSpace === null ? undefined : watched.get(watchedSpace);
    if (send === null || watchedSpace === null || members === undefined || members.size === 0) {
      return;
    }
    send({
      type: "presence.watch",
      spaceId: watchedSpace,
      memberIds: [...members.keys()].slice(0, LIMITS.presenceWatchMembers),
    });
    watchSentAt = timers.now();
    watchDueAt = watchSentAt + PRESENCE_WATCH_INTERVAL_MS;
    cancelWatch = timers.after(PRESENCE_WATCH_INTERVAL_MS, sendWatch);
  };

  // Was im selben Augenblick erscheint (eine Liste von Mitgliedern), geht als eine Meldung hinaus; wer durch eine lange Liste rollt, meldet höchstens eine je Sekunde, und die wartet nicht, bis das Rollen endet.
  const planWatch = () => {
    const now = timers.now();
    const since = watchSentAt === null ? Number.POSITIVE_INFINITY : now - watchSentAt;
    const wait = Math.max(PRESENCE_WATCH_DELAY_MS, PRESENCE_WATCH_PACE_MS - since);
    if (watchDueAt !== null && watchDueAt <= now + wait) {
      return;
    }
    cancelWatch?.();
    watchDueAt = now + wait;
    cancelWatch = timers.after(wait, sendWatch);
  };

  return {
    connected: (next) => {
      send = next;
      activitySentAt = null;
      typed = null;
      // Die neue Verbindung hat keine Konversation vorn und beobachtet niemanden.
      toldFocus = null;
      focusSentAt = null;
      watchSentAt = null;
      cancelFocus?.();
      sendActivity();
      sendFocus();
      sendWatch();
    },
    disconnected: () => {
      send = null;
      cancelFocus?.();
      cancelFocus = null;
      cancelWatch?.();
      cancelWatch = null;
      watchDueAt = null;
    },
    active: () => {
      activeAt = timers.now();
      sendActivity();
    },
    focus: (target) => {
      if (sameTarget(focused, target)) {
        return;
      }
      focused = target;
      planFocus();
    },
    regrouped: () => {
      if (focused !== null) {
        toldFocus = undefined;
        planFocus();
      }
    },
    typing: (place, stopped) => {
      if (send === null) {
        return;
      }
      const key = `${place.spaceId}:${place.conversationId}:${place.threadRootId ?? ""}`;
      const now = timers.now();
      if (stopped) {
        // Wer nichts angekündigt hat, nimmt auch nichts zurück.
        if (typed?.key !== key) {
          return;
        }
        typed = null;
      } else {
        if (typed?.key === key && now - typed.at < TYPING_SIGNAL_INTERVAL_MS) {
          return;
        }
        typed = { key, at: now };
      }
      send({
        type: "typing",
        spaceId: place.spaceId,
        conversationId: place.conversationId,
        ...(place.threadRootId === null ? {} : { threadRootId: place.threadRootId }),
        ...(stopped ? { stopped: true } : {}),
      });
    },
    watch: (spaceId, memberId) => {
      const members = watched.get(spaceId) ?? new Map<string, number>();
      watched.set(spaceId, members);
      const count = members.get(memberId) ?? 0;
      members.set(memberId, count + 1);
      if (count === 0 || watchedSpace !== spaceId) {
        watchedSpace = spaceId;
        planWatch();
      }
      let released = false;
      return () => {
        if (released) {
          return;
        }
        released = true;
        const left = (members.get(memberId) ?? 1) - 1;
        // Wer nicht mehr gezeigt wird, fehlt in der nächsten regelmäßigen Meldung; eigens gemeldet wird das nicht.
        if (left > 0) {
          members.set(memberId, left);
        } else {
          members.delete(memberId);
        }
      };
    },
  };
}

// Die Signale dieses Tabs: Es gibt eine Verbindung, also eine Stelle, die über sie spricht.
export const signals = createSignals();
