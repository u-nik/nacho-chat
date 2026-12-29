import { ChevronRight } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

// The heading's look: caption at 600 in `muted`, the chevron before the name (DESIGN.md, Spacing and sizes).
const HEADING =
  "flex min-h-8 min-w-0 flex-1 items-center gap-1 rounded-control px-1 text-caption font-semibold text-muted pointer-coarse:min-h-touch";

interface SidebarHeadingProps {
  // The heading's own ID, for the section it names.
  id: string;
  name: string;
  // The list below it, which it opens and closes.
  listId: string;
  collapsed: boolean;
  // Without it, the heading only names the list, which stays open: where the state cannot be stored.
  onToggle?: () => void;
  toggleRef?: Ref<HTMLButtonElement>;
  toggleTestId: string;
  nameTestId: string;
  // Right of the name: counters and actions.
  children?: ReactNode;
}

// The heading of a channel group and of the sections "Favorites", "Channels" and "Direct messages" alike (specification
// 3.24): a button that collapses and expands the list below it, with a chevron that points down while it is open;
// hovered it shows `surface-glass`.
export function SidebarHeading({
  id,
  name,
  listId,
  collapsed,
  onToggle,
  toggleRef,
  toggleTestId,
  nameTestId,
  children,
}: SidebarHeadingProps) {
  const label = (
    <>
      {/* It points down while the list is open, and turns as it collapses (DESIGN.md, Focus and motion). */}
      <ChevronRight
        aria-hidden="true"
        className={cn(
          "size-4 shrink-0 transition-transform duration-(--dur-2) ease-out",
          onToggle === undefined ? "rotate-90" : "group-aria-expanded/toggle:rotate-90",
        )}
      />
      <span className="truncate" data-testid={nameTestId}>
        {name}
      </span>
    </>
  );
  return (
    <div className="group/header flex min-h-8 min-w-0 items-center gap-1 pointer-coarse:min-h-touch">
      <h2 id={id} className="flex min-w-0 flex-1">
        {onToggle === undefined ? (
          <span className={HEADING}>{label}</span>
        ) : (
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={!collapsed}
            aria-controls={listId}
            className={cn(HEADING, "group/toggle transition-colors hover:bg-surface-glass")}
            onClick={onToggle}
            data-testid={toggleTestId}
          >
            {label}
          </button>
        )}
      </h2>
      {children}
    </div>
  );
}
