import type { components } from "./api/schema";

type MemberKind = components["schemas"]["MemberKind"];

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

// What a selection offers: the matches without the person themselves (null: with them, as for a group) and without those
// already chosen, who are at the top anyway, nor those `excluded`.
export function offeredMembers<T extends { id: string }>(
  found: readonly T[],
  ownMemberId: string | null,
  selected: readonly { id: string }[],
  excluded: readonly string[] = [],
): T[] {
  const left = new Set([...selected.map((entry) => entry.id), ...excluded]);
  return found.filter((member) => member.id !== ownMemberId && !left.has(member.id));
}

// Why a person cannot be chosen for a direct message beside whom is chosen already: somebody of another Space
// (docs/specification.md 3.27) is written to one to one, never in a group. `external`: somebody is chosen already, so
// nobody of another Space joins; `withExternal`: somebody of another Space is chosen, so nobody else joins.
export type DirectChoiceLock = "external" | "withExternal";

export function directChoiceLock(
  member: { id: string; kind?: MemberKind },
  selected: readonly { id: string; kind?: MemberKind }[],
): DirectChoiceLock | null {
  if (selected.some((entry) => entry.id === member.id)) {
    return null;
  }
  if (member.kind === "external") {
    return selected.length > 0 ? "external" : null;
  }
  return selected.some((entry) => entry.kind === "external") ? "withExternal" : null;
}
