import { useSuspenseQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { spaceQueries } from "@/lib/queries/spaces";
import { spaceBySlug } from "@/lib/spaces";
import type { Space } from "@/types";

// Die eine Stelle, die den aktiven Space bestimmt: der Slug der Route gegen die Spaces des Accounts. Null: unbekannt oder fremd.
export function useActiveSpace(): Space | null {
  const { slug } = useParams({ from: "/_app/s/$slug" });
  const { data } = useSuspenseQuery(spaceQueries.list());
  return spaceBySlug(data.items, slug);
}

// Für Ansichten unterhalb von /s/$slug: Die Route zeigt sie nur, wenn es den Space gibt.
export function useSpace(): Space {
  const space = useActiveSpace();
  if (space === null) {
    throw new Error("Kein aktiver Space: Diese Ansicht gehört unter /s/$slug");
  }
  return space;
}
