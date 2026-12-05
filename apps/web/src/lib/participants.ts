import type { Member } from "../types/index.ts";

// Wen man dazuholen kann: aktive Mitglieder des Space, ohne die eigene Person und ohne die, die schon dabei sind.
export function selectableMembers(
  members: readonly Member[],
  ownMemberId: string,
  present: ReadonlySet<string> = new Set(),
): Member[] {
  return members.filter((member) => member.status === "active" && member.id !== ownMemberId && !present.has(member.id));
}

function fold(value: string, locale: string): string {
  return value.normalize("NFKC").toLocaleLowerCase(locale);
}

// Die Suche über die geladene Liste: Jedes Wort der Eingabe muss im Namen vorkommen, ohne Rücksicht auf Groß und Klein.
export function matchingMembers(members: readonly Member[], search: string, locale: string): Member[] {
  const words = fold(search, locale)
    .split(/\p{White_Space}+/u)
    .filter((word) => word !== "");
  if (words.length === 0) {
    return [...members];
  }
  return members.filter((member) => {
    const name = fold(member.name, locale);
    return words.every((word) => name.includes(word));
  });
}

// Wählt ein Mitglied an oder ab. Ist die Höchstzahl erreicht, kommt niemand mehr dazu.
export function toggleSelected(selected: readonly string[], memberId: string, max: number): string[] {
  if (selected.includes(memberId)) {
    return selected.filter((id) => id !== memberId);
  }
  return selected.length >= max ? [...selected] : [...selected, memberId];
}

// Von einer Auswahl gilt nur, wer noch wählbar ist: Inzwischen kann jemand den Space verlassen haben oder schon dabei sein.
export function validSelection(selected: readonly string[], selectable: readonly Member[]): string[] {
  return selected.filter((id) => selectable.some((member) => member.id === id));
}

// Eine Direktnachricht braucht mindestens eine und höchstens `max` andere Personen.
export function isDirectSelection(selected: readonly string[], max: number): boolean {
  return selected.length >= 1 && selected.length <= max;
}
