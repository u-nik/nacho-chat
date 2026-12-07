import { Link } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SIDEBAR_LINK } from "./sidebar-link";

// The way to the search across messages and file names of the Space.
export function SearchLink({ space }: { space: Space }) {
  const texts = useMessages().search;
  return (
    <Link
      to="/s/$slug/search"
      params={{ slug: space.slug }}
      className={cn(SIDEBAR_LINK, "shrink-0")}
      data-testid="nav-search"
    >
      <Search aria-hidden="true" />
      {texts.title}
    </Link>
  );
}
