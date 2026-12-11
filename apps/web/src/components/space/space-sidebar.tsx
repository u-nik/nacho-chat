import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { Area } from "@/components/layout/area";
import { LoadingLines } from "@/components/layout/loading-lines";
import { ConversationNav } from "@/components/sidebar/conversation-nav";
import { ScheduledLink } from "@/components/sidebar/scheduled-link";
import { SearchLink } from "@/components/sidebar/search-link";
import { SwitcherButton } from "@/components/sidebar/switcher-button";
import { ThreadsLink } from "@/components/sidebar/threads-link";
import { Button } from "@/components/ui/button";
import { groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { OwnStatus } from "./own-status";
import { SpaceIcon } from "./space-icon";
import { SpaceMenu } from "./space-menu";

// The sidebar of the active Space, on the shell: its name with the Space menu, the person's role and status, and their
// own conversations.
export function SpaceSidebar({ space }: { space: Space }) {
  const messages = useMessages();
  const role = space.membership.role;
  // The groups of the Space stay loaded while it is open: whether a new message mentions the person through a group
  // decides its counter (specification 3.21). Without them, the counters ask the server.
  useQuery(groupQueries.list(space.id));
  return (
    <aside className="nav-scope flex min-h-0 flex-1 flex-col" data-testid="space-sidebar" data-role={role}>
      <header className="flex min-h-16 shrink-0 items-center gap-3 px-4 pt-3 pb-1">
        <SpaceIcon id={space.id} name={space.name} icon={space.icon} src={space.iconUrl} size="sm" />
        <div className="flex min-w-0 flex-1 flex-col">
          <SpaceMenu space={space} />
          <p className="flex min-w-0 items-center gap-1 text-caption text-muted">
            <span className="truncate">{messages.roles[role]}</span>
            <span aria-hidden="true">·</span>
            <OwnStatus space={space} />
          </p>
        </div>
      </header>
      <nav aria-label={space.name} className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-2 pt-2 pb-3">
        <div className="flex flex-col">
          <SwitcherButton />
          <SearchLink space={space} />
          <ThreadsLink space={space} />
          <ScheduledLink space={space} />
        </div>
        <Area
          pending={
            <LoadingLines label={messages.loading} testId="conversation-nav-pending" rows={4} avatar="sm" lines={1} />
          }
          fallback={(_error, retry) => (
            <div role="alert" className="flex flex-col items-start gap-2 px-2" data-testid="conversation-nav-error">
              <p className="flex items-center gap-2 text-caption text-muted">
                <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
                {messages.sidebar.failed}
              </p>
              <Button variant="secondary" size="sm" onClick={retry}>
                {messages.errorView.retry}
              </Button>
            </div>
          )}
        >
          <ConversationNav space={space} />
        </Area>
      </nav>
    </aside>
  );
}
