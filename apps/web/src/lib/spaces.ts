import type { components } from "./api/schema";

type Space = components["schemas"]["Space"];

// Heute steht der Space im Pfad; später kann zusätzlich der Hostname entscheiden (Spezifikation 5.13).
export function spaceBySlug(spaces: readonly Space[], slug: string): Space | null {
  return spaces.find((space) => space.slug === slug) ?? null;
}

// Wohin die Startseite führt: in den zuletzt geöffneten Space, sonst in den ersten; gelöschte sind kein Ziel.
export function startSpace(spaces: readonly Space[], lastSpaceId: string | null): Space | null {
  const usable = spaces.filter((space) => space.deletion == null);
  return usable.find((space) => space.id === lastSpaceId) ?? usable[0] ?? null;
}
