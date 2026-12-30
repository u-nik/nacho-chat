import type { components } from "./api/schema";

type Space = components["schemas"]["Space"];
type SpaceList = components["schemas"]["SpaceList"];

// Today the Space is in the path; later the hostname can decide as well (specification 5.13).
export function spaceBySlug(spaces: readonly Space[], slug: string): Space | null {
  return spaces.find((space) => space.slug === slug) ?? null;
}

// Whether anybody can work in the Space: neither deleted nor suspended by a platform admin (specification 3.2, 3.37). In
// one that is not, the server answers nothing but what leads out of it, so nothing is asked of it. A server of the
// previous release does not send the suspension.
export function isInUse(space: Pick<Space, "deletion" | "suspension">): boolean {
  return space.deletion == null && space.suspension == null;
}

// Where the start page leads: to the Space opened last, otherwise to the first one that is in use. Whoever is only in
// suspended ones gets to such a one, which says so: the start page would tell them that they are in none. A deleted one
// is no destination.
export function startSpace(spaces: readonly Space[], lastSpaceId: string | null): Space | null {
  const usable = spaces.filter(isInUse);
  const target = usable.find((space) => space.id === lastSpaceId) ?? usable[0];
  return target ?? spaces.find((space) => space.deletion == null) ?? null;
}

// The Space the address currently shows and whose conversations someone therefore sees: the one for the route's slug,
// as long as it is in use. Without a slug (start page, profile) none; the order of the list never decides.
export function shownSpace(spaces: readonly Space[], slug: string | null): Space | null {
  const space = slug === null ? null : spaceBySlug(spaces, slug);
  return space === null || !isInUse(space) ? null : space;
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
