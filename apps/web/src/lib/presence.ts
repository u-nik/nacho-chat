import type { PresenceStatus } from "../types/index.ts";
import type { components } from "./api/schema";

type Schemas = components["schemas"];

// What the tab last heard about a member, and when (milliseconds since 1970).
export interface HeardStatus {
  status: PresenceStatus;
  // Whether the member's notifications are paused; the server says neither why nor until when.
  paused: boolean;
  at: number;
}

export type PresenceState = Readonly<Record<string, HeardStatus>>;

export function presenceKey(spaceId: string, memberId: string): string {
  return `${spaceId}:${memberId}`;
}

// The server names whom it knows something about. Even a response that says nothing new counts: it extends how long the
// status holds. One that leaves out whether the notifications are paused (from a pod of an earlier release, for example)
// changes nothing about that.
export function withHeard(
  state: PresenceState,
  spaceId: string,
  members: readonly Schemas["MemberPresence"][],
  now: number,
): PresenceState {
  if (members.length === 0) {
    return state;
  }
  const next = { ...state };
  for (const member of members) {
    const key = presenceKey(spaceId, member.memberId);
    const paused = member.notificationsPaused ?? state[key]?.paused ?? false;
    next[key] = { status: member.status, paused, at: now };
  }
  return next;
}

// Whoever the server has said nothing about for a while has no status any more: it leaves out whom it knows nothing
// about instead of reporting "offline", and an old state would otherwise stay as long as the connection holds. Without
// a change it stays the same object.
export function withoutStale(state: PresenceState, now: number, staleAfterMs: number): PresenceState {
  const fresh = Object.entries(state).filter(([, heard]) => heard.at + staleAfterMs > now);
  return fresh.length === Object.keys(state).length ? state : Object.fromEntries(fresh);
}

// When the next status expires; null if none is known.
export function nextStale(state: PresenceState, staleAfterMs: number): number | null {
  let earliest: number | null = null;
  for (const heard of Object.values(state)) {
    if (earliest === null || heard.at < earliest) {
      earliest = heard.at;
    }
  }
  return earliest === null ? null : earliest + staleAfterMs;
}
