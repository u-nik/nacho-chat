import { TYPING_NAMES_MAX } from "../constants/chat.ts";

// Wer gerade wo tippt. Nichts davon ist gespeichert: Es gilt, bis seine Frist abläuft oder eine Nachricht der Person eintrifft.
export interface Typist {
  memberId: string;
  name: string;
  // Bis wann die Anzeige ohne ein weiteres Zeichen gilt (Millisekunden seit 1970).
  until: number;
}

export type TypingState = Readonly<Record<string, readonly Typist[]>>;

// Der Ort einer Tipp-Anzeige: das Eingabefeld einer Konversation oder eines Threads darin.
export function typingKey(conversationId: string, threadRootId: string | null): string {
  return threadRootId === null ? conversationId : `${conversationId}:${threadRootId}`;
}

// Wer weitertippt, behält seinen Platz: Die Namen stehen in der Reihenfolge, in der sie zu tippen begannen, und springen nicht mit jedem Signal um.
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

// Was abgelaufen ist, fällt weg; ohne Änderung bleibt es dasselbe Objekt.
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

// Wann als Nächstes etwas abläuft; null, wenn niemand tippt.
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
  // Bis zu drei Namen in der Reihenfolge, in der sie zu tippen begannen.
  { kind: "named"; names: string[] } | { kind: "several" };

// Was die Anzeige sagt: die Namen der anderen, ab dem vierten nur noch „Mehrere Personen“. Sich selbst sieht niemand tippen.
export function typingNotice(typists: readonly Typist[] | undefined, ownMemberId: string): TypingNotice | null {
  const others = (typists ?? []).filter((entry) => entry.memberId !== ownMemberId);
  if (others.length === 0) {
    return null;
  }
  return others.length > TYPING_NAMES_MAX
    ? { kind: "several" }
    : { kind: "named", names: others.map((entry) => entry.name) };
}
