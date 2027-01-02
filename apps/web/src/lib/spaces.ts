import type { components } from "./api/schema";

type Space = components["schemas"]["Space"];
type SpaceList = components["schemas"]["SpaceList"];

// Today the Space is in the path; later the hostname can decide as well (specification 5.13).
export function spaceBySlug(spaces: readonly Space[], slug: string): Space | null {
  return spaces.find((space) => space.slug === slug) ?? null;
}

// Whether `$$…$$` in the messages of the Space is a formula (specification 3.7). Missing in the answer of a server of an
// earlier release, which has none.
export function hasFormulas(space: Pick<Space, "settings">): boolean {
  return space.settings.formulas === true;
}

// Where the start page leads: to the Space opened last, otherwise to the first one; deleted ones are not a destination.
export function startSpace(spaces: readonly Space[], lastSpaceId: string | null): Space | null {
  const usable = spaces.filter((space) => space.deletion == null);
  return usable.find((space) => space.id === lastSpaceId) ?? usable[0] ?? null;
}

// The Space the address currently shows and whose conversations someone therefore sees: the one for the route's slug,
// as long as it is not deleted. Without a slug (start page, profile) none; the order of the list never decides.
export function shownSpace(spaces: readonly Space[], slug: string | null): Space | null {
  const space = slug === null ? null : spaceBySlug(spaces, slug);
  return space === null || space.deletion != null ? null : space;
}

// A Space as an action answered with it, in place of the one loaded before. Only loading the Space names its numbers
// (`usage`, for whoever manages it): the answer of a change keeps the ones known, which it did not change.
export function withKnownUsage(previous: Space | undefined, saved: Space): Space {
  return saved.usage === undefined && previous?.usage !== undefined ? { ...saved, usage: previous.usage } : saved;
}

// Enters an action's response into the list of Spaces: replaces the Space with the same ID; a new one goes at the end.
export function withSpace(list: SpaceList | undefined, space: Space): SpaceList | undefined {
  if (list === undefined) {
    return undefined;
  }
  const known = list.items.some((entry) => entry.id === space.id);
  return {
    ...list,
    items: known ? list.items.map((entry) => (entry.id === space.id ? space : entry)) : [...list.items, space],
  };
}

export function withoutSpace(list: SpaceList | undefined, spaceId: string): SpaceList | undefined {
  if (list === undefined) {
    return undefined;
  }
  return { ...list, items: list.items.filter((entry) => entry.id !== spaceId) };
}

// Changes individual details of a Space in the list, such as one's own role or the state of its deletion.
export function withSpaceChange(
  list: SpaceList | undefined,
  spaceId: string,
  change: (space: Space) => Space,
): SpaceList | undefined {
  if (list === undefined) {
    return undefined;
  }
  return { ...list, items: list.items.map((entry) => (entry.id === spaceId ? change(entry) : entry)) };
}
