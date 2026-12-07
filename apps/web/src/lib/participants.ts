// Selects or deselects a member. Once the maximum is reached, nobody else is added.
export function toggleSelected<T extends { id: string }>(selected: readonly T[], member: T, max: number): T[] {
  if (selected.some((entry) => entry.id === member.id)) {
    return selected.filter((entry) => entry.id !== member.id);
  }
  return selected.length >= max ? [...selected] : [...selected, member];
}

// A direct message needs at least one and at most `max` other people.
export function isDirectSelection(selected: readonly unknown[], max: number): boolean {
  return selected.length >= 1 && selected.length <= max;
}

// What a selection offers: the matches without the person themselves and without those already chosen, who are at the
// top anyway.
export function offeredMembers<T extends { id: string }>(
  found: readonly T[],
  ownMemberId: string,
  selected: readonly { id: string }[],
): T[] {
  const chosen = new Set(selected.map((entry) => entry.id));
  return found.filter((member) => member.id !== ownMemberId && !chosen.has(member.id));
}
