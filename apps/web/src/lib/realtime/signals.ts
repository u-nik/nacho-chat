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

// What the tab says over the connection (the schemas with the suffix `Signal`): only ephemeral state that nobody
// stores.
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

// Where someone is typing: in the composer of a conversation or of a thread in it.
export interface TypingPlace extends FocusTarget {
  threadRootId: string | null;
}

export interface SignalTimers {
  now: () => number;
  // Calls `run` once after `ms`; the return value cancels it.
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
  // The connection is up (again): the server knows nothing about this connection and learns everything anew.
  connected: (send: Send) => void;
  disconnected: () => void;
  // The person did something in this tab.
  active: () => void;
  // Which conversation is in front; null: none.
  focus: (target: FocusTarget | null) => void;
  // The server may now follow different conversations for this tab (a join, a leave, a new resync): it learns once more
  // what is in front, because it did not accept that for a conversation it did not yet attribute to the tab.
  regrouped: () => void;
  typing: (place: TypingPlace, stopped: boolean) => void;
  // This member's status is being shown; the return value unregisters it again.
  watch: (spaceId: string, memberId: string) => () => void;
}

function sameTarget(left: FocusTarget | null, right: FocusTarget | null): boolean {
  return left?.spaceId === right?.spaceId && left?.conversationId === right?.conversationId;
}

// Holds what the server should know about this tab and tells it: immediately if the connection is up, otherwise as soon
// as it is. This place limits how often something goes out; the server disconnects whoever sends more than a human can
// trigger.
export function createSignals(timers: SignalTimers = BROWSER_TIMERS): Signals {
  let send: Send | null = null;
  let activeAt: number | null = null;
  let activitySentAt: number | null = null;
  let focused: FocusTarget | null = null;
  // What the server last learned over this connection; undefined: it should hear it once more.
  let toldFocus: FocusTarget | null | undefined = null;
  let focusSentAt: number | null = null;
  let cancelFocus: (() => void) | null = null;
  let typed: { key: string; at: number } | null = null;
  // Per Space, how often each member is currently shown. The server keeps one Space per connection: the last one
  // reported.
  const watched = new Map<string, Map<string, number>>();
  let watchedSpace: string | null = null;
  let watchSentAt: number | null = null;
  // When the next list goes out; null: none is planned.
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
    // A new connection learns how long ago the last action was: otherwise the server would count the ten minutes from
    // the start. What is done afterwards it learns at once, not only after the pause between two reports: until then it
    // would count from the old time, and someone typing right now would count as away.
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

  // What changes several times in one moment (a switch first clears and then sets again) goes out as one signal.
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

  // What appears in the same moment (a list of members) goes out as one report; whoever scrolls through a long list
  // reports at most one per second, and that one does not wait until the scrolling ends.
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
      // The new connection has no conversation in front and watches nobody.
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
        // Whoever announced nothing takes nothing back.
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
        // A member who is no longer shown is missing from the next regular report; that is not reported separately.
        if (left > 0) {
          members.set(memberId, left);
        } else {
          members.delete(memberId);
        }
      };
    },
  };
}

// This tab's signals: there is one connection, so one place that talks over it.
export const signals = createSignals();
