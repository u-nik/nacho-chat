import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import { SpaceIcon } from "./space-icon";

// Die Spaces des Accounts in der Space-Leiste; der aktive trägt eine Marke am Rand, ein gelöschter ein Zeichen.
export function SpaceRailList() {
  const messages = useMessages();
  const { data } = useSuspenseQuery(spaceQueries.list());
  return (
    <ul className="flex min-h-0 flex-col items-center gap-2 overflow-y-auto px-3 py-1" data-testid="space-rail-list">
      {data.items.map((space) => {
        const deleted = space.deletion != null;
        const label = deleted ? messages.shell.deletedSpace(space.name) : space.name;
        return (
          <li key={space.id} className="relative">
            <Link
              to="/s/$slug"
              params={{ slug: space.slug }}
              aria-label={label}
              title={label}
              className="group relative flex rounded-control"
              data-testid="space-rail-item"
              data-slug={space.slug}
              data-icon={space.icon}
              data-deleted={deleted}
            >
              <span
                aria-hidden="true"
                className="absolute top-1/2 -left-3 hidden h-6 w-1 -translate-y-1/2 rounded-full bg-foreground group-aria-[current=page]:block"
              />
              <SpaceIcon
                name={space.name}
                icon={space.icon}
                className="transition-colors group-hover:bg-surface-raised group-aria-[current=page]:border-foreground group-data-[deleted=true]:opacity-50"
              />
              {deleted && (
                <span
                  aria-hidden="true"
                  className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full border border-border bg-surface text-danger"
                >
                  <Trash2 className="size-3" />
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
