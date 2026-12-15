import { useSuspenseQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { spaceQueries } from "@/lib/queries/spaces";
import { spaceBySlug } from "@/lib/spaces";
import type { Space } from "@/types";

// The one place that determines the active Space: the route's slug against the account's Spaces. Null: unknown, not one
// of the account's Spaces, or a view outside a Space (the navigation drawer is there too).
export function useActiveSpace(): Space | null {
  const slug = useParams({ strict: false, select: (params) => params.slug });
  const { data } = useSuspenseQuery(spaceQueries.list());
  return slug === undefined ? null : spaceBySlug(data.items, slug);
}

// For views below /s/$slug: the route shows them only if the Space exists.
export function useSpace(): Space {
  const space = useActiveSpace();
  if (space === null) {
    throw new Error("No active Space: this view belongs under /s/$slug");
  }
  return space;
}
