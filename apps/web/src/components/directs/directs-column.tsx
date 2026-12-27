import { useQuery } from "@tanstack/react-query";
import { Link, useMatch } from "@tanstack/react-router";
import { ArrowLeft, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NewDirectDialog } from "@/components/direct/new-direct-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import type { DirectsView } from "@/lib/directs";
import { requestDirectsFocus, takeDirectsFocus } from "@/lib/directs-in-view";
import { seesWholeSpace } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { DirectsPanel } from "./directs-panel";

interface DirectsColumnProps {
  space: Space;
  view: DirectsView;
  onView: (view: DirectsView) => void;
}

// The list of all direct messages in the place of the sidebar's content, with the way back to it at its top; the
// conversation that is open stays beside it (specification 3.16).
export function DirectsColumn({ space, view, onView }: DirectsColumnProps) {
  const messages = useMessages();
  const texts = messages.directs;
  // The groups of the Space stay loaded here as well, for the counters (SpaceSidebar).
  useQuery({ ...groupQueries.list(space.id), enabled: seesWholeSpace(space.membership.role) });
  const [creating, setCreating] = useState(false);
  // On its way to a conversation the page of the list has no sidebar of its own to go back to.
  const arriving = useMatch({ from: "/_app/s/$slug/directs", shouldThrow: false, select: () => true }) === true;
  const back = useRef<HTMLAnchorElement>(null);
  // The entry of the sidebar that led here is gone, and focus with it.
  useEffect(() => {
    if (takeDirectsFocus("back")) {
      back.current?.focus();
    }
  }, []);
  const backLink = {
    ref: back,
    "aria-label": texts.back,
    title: texts.back,
    className: cn(
      buttonVariants({ variant: "ghost", size: "icon" }),
      "-ml-2 shrink-0 text-muted hover:text-foreground",
    ),
    onClick: () => requestDirectsFocus("entry"),
    "data-testid": "directs-back",
  };
  return (
    <aside
      aria-label={texts.title}
      className="nav-scope flex min-h-0 flex-1 flex-col"
      data-testid="directs-column"
      data-view={view}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-2 px-4 pt-3 pb-1">
        {arriving ? (
          <Link to="/s/$slug" params={{ slug: space.slug }} {...backLink}>
            <ArrowLeft aria-hidden="true" />
          </Link>
        ) : (
          <Link to="." params search={(now) => ({ ...now, directs: undefined })} {...backLink}>
            <ArrowLeft aria-hidden="true" />
          </Link>
        )}
        <h2 className="min-w-0 flex-1 truncate text-heading">{texts.title}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={messages.sidebar.newDirect}
          title={messages.sidebar.newDirect}
          className="shrink-0 text-muted hover:text-foreground"
          onClick={() => setCreating(true)}
          data-testid="directs-new"
        >
          <Plus aria-hidden="true" />
        </Button>
      </header>
      <DirectsPanel space={space} view={view} onView={onView} onShell onNew={() => setCreating(true)} />
      <NewDirectDialog space={space} open={creating} onOpenChange={setCreating} />
    </aside>
  );
}
