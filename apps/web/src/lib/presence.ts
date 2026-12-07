import type { PresenceStatus } from "../types/index.ts";
import type { components } from "./api/schema";

type Schemas = components["schemas"];

// Was der Tab über ein Mitglied zuletzt hörte, und wann (Millisekunden seit 1970).
export interface HeardStatus {
  status: PresenceStatus;
  at: number;
}

export type PresenceState = Readonly<Record<string, HeardStatus>>;

export function presenceKey(spaceId: string, memberId: string): string {
  return `${spaceId}:${memberId}`;
}

// Der Server nennt, über wen er etwas weiß. Auch eine Antwort, die nichts Neues sagt, zählt: Sie verlängert, wie lange der Status gilt.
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
    next[presenceKey(spaceId, member.memberId)] = { status: member.status, at: now };
  }
  return next;
}

// Über wen der Server länger nichts sagte, hat keinen Status mehr: Er lässt aus, über wen er nichts weiß, statt „offline“ zu melden, und ein alter Stand bliebe sonst stehen, solange die Verbindung hält. Ohne Änderung bleibt es dasselbe Objekt.
export function withoutStale(state: PresenceState, now: number, staleAfterMs: number): PresenceState {
  const fresh = Object.entries(state).filter(([, heard]) => heard.at + staleAfterMs > now);
  return fresh.length === Object.keys(state).length ? state : Object.fromEntries(fresh);
}

// Wann als Nächstes ein Status verfällt; null, wenn keiner bekannt ist.
export function nextStale(state: PresenceState, staleAfterMs: number): number | null {
  let earliest: number | null = null;
  for (const heard of Object.values(state)) {
    if (earliest === null || heard.at < earliest) {
      earliest = heard.at;
    }
  }
  return earliest === null ? null : earliest + staleAfterMs;
}
