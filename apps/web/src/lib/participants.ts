// Wählt ein Mitglied an oder ab. Ist die Höchstzahl erreicht, kommt niemand mehr dazu.
export function toggleSelected<T extends { id: string }>(selected: readonly T[], member: T, max: number): T[] {
  if (selected.some((entry) => entry.id === member.id)) {
    return selected.filter((entry) => entry.id !== member.id);
  }
  return selected.length >= max ? [...selected] : [...selected, member];
}

// Eine Direktnachricht braucht mindestens eine und höchstens `max` andere Personen.
export function isDirectSelection(selected: readonly unknown[], max: number): boolean {
  return selected.length >= 1 && selected.length <= max;
}

// Was eine Auswahl anbietet: die Treffer ohne die eigene Person und ohne die schon Gewählten, die ohnehin oben stehen.
export function offeredMembers<T extends { id: string }>(
  found: readonly T[],
  ownMemberId: string,
  selected: readonly { id: string }[],
): T[] {
  const chosen = new Set(selected.map((entry) => entry.id));
  return found.filter((member) => member.id !== ownMemberId && !chosen.has(member.id));
}
