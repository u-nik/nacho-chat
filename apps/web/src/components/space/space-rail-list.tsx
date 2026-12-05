import { useSuspenseQuery } from "@tanstack/react-query";
import { spaceQueries } from "@/lib/queries/spaces";
import { SpaceRailItem } from "./space-rail-item";

// Die Spaces des Accounts in der Space-Leiste.
export function SpaceRailList() {
  const { data } = useSuspenseQuery(spaceQueries.list());
  return (
    <ul className="flex min-h-0 flex-col items-center gap-2 overflow-y-auto px-3 py-1" data-testid="space-rail-list">
      {data.items.map((space) => (
        <li key={space.id} className="relative">
          <SpaceRailItem space={space} />
        </li>
      ))}
    </ul>
  );
}
