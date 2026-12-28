import { useQuery } from "@tanstack/react-query";
import { Area } from "@/components/layout/area";
import { LoadingLines } from "@/components/layout/loading-lines";
import { ActivityLink } from "@/components/sidebar/activity-link";
import { ConversationNav } from "@/components/sidebar/conversation-nav";
import { DirectsLink } from "@/components/sidebar/directs-link";
import { DraftsLink } from "@/components/sidebar/drafts-link";
import { SavedLink } from "@/components/sidebar/saved-link";
import { SearchLink } from "@/components/sidebar/search-link";
import { SidebarFailure } from "@/components/sidebar/sidebar-failure";
import { SwitcherButton } from "@/components/sidebar/switcher-button";
import { ThreadsLink } from "@/components/sidebar/threads-link";
import { seesWholeSpace } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { OwnRole } from "./own-role";
import { OwnStatus } from "./own-status";
import { SpaceIcon } from "./space-icon";
import { SpaceMenu } from "./space-menu";

// The sidebar of the active Space, on the shell: its name with the Space menu, the person's role and status, and their
// own conversations. In the narrow layout, the drawer shows the Space's icon in the rail next to it only.
export function SpaceSidebar({ space }: { space: Space }) {
  const messages = useMessages();
  const role = space.membership.role;
  // The groups of the Space stay loaded while it is open: whether a new message mentions the person through a group
  // decides its counter (specification 3.21). Without them, the counters ask the server. A guest sees no group and is
  // in none (3.3): nothing to load.
  useQuery({ ...groupQueries.list(space.id), enabled: seesWholeSpace(role) });
  return (
    <aside className="nav-scope flex min-h-0 flex-1 flex-col" data-testid="space-sidebar" data-role={role}>
      <header className="flex min-h-16 shrink-0 items-center gap-3 px-4 pt-3 pb-1">
        <SpaceIcon
          id={space.id}
          name={space.name}
          icon={space.icon}
          src={space.iconUrl}
          size="sm"
          className="max-md:hidden"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <SpaceMenu space={space} />
          <p className="flex min-w-0 items-center gap-1 text-caption text-muted">
            <OwnRole space={space} />
            <span aria-hidden="true">·</span>
            <OwnStatus space={space} />
          </p>
        </div>
      </header>
      {/* Positioned, the list lies over the end of the status's area for a finger above it (`touch-target-down`) and
          keeps its own taps, also scrolled. */}
      <nav aria-label={space.name} className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-2 pt-2 pb-3">
        <div className="flex flex-col">
          <SwitcherButton />
          <SearchLink space={space} />
          <ActivityLink space={space} />
          <ThreadsLink space={space} />
          <DirectsLink space={space} />
          <SavedLink space={space} />
          <DraftsLink space={space} />
        </div>
        <Area
          pending={
            <LoadingLines label={messages.loading} testId="conversation-nav-pending" rows={4} avatar="sm" lines={1} />
          }
          fallback={(_error, retry) => (
            <SidebarFailure text={messages.sidebar.failed} onRetry={retry} testId="conversation-nav-error" />
          )}
        >
          <ConversationNav space={space} />
        </Area>
      </nav>
    </aside>
  );
}
