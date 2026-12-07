import { TYPING_NAMES_MAX } from "../constants/chat.ts";

// Who is typing where right now. None of it is stored: it holds until its deadline expires or a message from the person
// arrives.
export interface Typist {
  memberId: string;
  name: string;
  // Until when the indicator holds without another keystroke (milliseconds since 1970).
  until: number;
}

export type TypingState = Readonly<Record<string, readonly Typist[]>>;

// The place of a typing indicator: the composer of a conversation or of a thread in it.
export function typingKey(conversationId: string, threadRootId: string | null): string {
  return threadRootId === null ? conversationId : `${conversationId}:${threadRootId}`;
}

// Whoever keeps typing keeps their place: the names appear in the order in which they started typing and do not jump
// around with every signal.
export function withTypist(state: TypingState, key: string, typist: Typist): TypingState {
  const typists = state[key] ?? [];
  const known = typists.some((entry) => entry.memberId === typist.memberId);
  const next = known
    ? typists.map((entry) => (entry.memberId === typist.memberId ? typist : entry))
    : [...typists, typist];
  return { ...state, [key]: next };
}

export function withoutTypist(state: TypingState, key: string, memberId: string): TypingState {
  const typists = state[key];
  if (typists === undefined || !typists.some((entry) => entry.memberId === memberId)) {
    return state;
  }
  const left = typists.filter((entry) => entry.memberId !== memberId);
  const { [key]: _removed, ...rest } = state;
  return left.length === 0 ? rest : { ...rest, [key]: left };
}

// Whatever has expired drops out; without a change it stays the same object.
export function withoutExpired(state: TypingState, now: number): TypingState {
  let next: Record<string, readonly Typist[]> | null = null;
  for (const [key, typists] of Object.entries(state)) {
    const left = typists.filter((entry) => entry.until > now);
    if (left.length === typists.length) {
      continue;
    }
    next ??= { ...state };
    if (left.length === 0) {
      delete next[key];
    } else {
      next[key] = left;
    }
  }
  return next ?? state;
}

// When something expires next; null if nobody is typing.
export function nextExpiry(state: TypingState): number | null {
  let earliest: number | null = null;
  for (const typists of Object.values(state)) {
    for (const typist of typists) {
      earliest = earliest === null ? typist.until : Math.min(earliest, typist.until);
    }
  }
  return earliest;
}

export type TypingNotice =
  // Up to three names in the order in which they started typing.
  { kind: "named"; names: string[] } | { kind: "several" };

// What the indicator says: the names of the others, from the fourth on only "Several people". Nobody sees themselves
// typing.
export function typingNotice(typists: readonly Typist[] | undefined, ownMemberId: string): TypingNotice | null {
  const others = (typists ?? []).filter((entry) => entry.memberId !== ownMemberId);
  if (others.length === 0) {
    return null;
  }
  return others.length > TYPING_NAMES_MAX
    ? { kind: "several" }
    : { kind: "named", names: others.map((entry) => entry.name) };
}
