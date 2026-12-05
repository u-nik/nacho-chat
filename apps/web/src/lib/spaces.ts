import type { components } from "./api/schema";

type Space = components["schemas"]["Space"];
type SpaceList = components["schemas"]["SpaceList"];

// Heute steht der Space im Pfad; später kann zusätzlich der Hostname entscheiden (Spezifikation 5.13).
export function spaceBySlug(spaces: readonly Space[], slug: string): Space | null {
  return spaces.find((space) => space.slug === slug) ?? null;
}

// Wohin die Startseite führt: in den zuletzt geöffneten Space, sonst in den ersten; gelöschte sind kein Ziel.
export function startSpace(spaces: readonly Space[], lastSpaceId: string | null): Space | null {
  const usable = spaces.filter((space) => space.deletion == null);
  return usable.find((space) => space.id === lastSpaceId) ?? usable[0] ?? null;
}

// Die Antwort einer Aktion in die Liste der Spaces eintragen: ersetzt den Space mit derselben Kennung, ein neuer steht am Ende.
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

// Ändert einzelne Angaben eines Space in der Liste, etwa die eigene Rolle oder den Stand der Löschung.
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
