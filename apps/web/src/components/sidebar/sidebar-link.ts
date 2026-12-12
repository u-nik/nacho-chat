// A navigation entry in the sidebar, all alike and in normal weight: semibold marks what is unread (DESIGN.md,
// Typography). Hovered it shows glass over the shell; the current entry floats as a surface of its own (nav-current).
export const SIDEBAR_LINK =
  "flex h-9 items-center gap-2 pointer-coarse:h-touch rounded-control px-2 text-label font-normal text-muted transition-colors hover:bg-surface-glass hover:text-foreground aria-[current=page]:nav-current [&>svg]:size-4 [&>svg]:shrink-0";

// What is unread in an entry: its name in the foreground and semibold.
export const SIDEBAR_UNREAD = "font-semibold text-foreground";
