import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { Bot, MailPlus, Palette, Settings, TriangleAlert, Users, UsersRound } from "lucide-react";
import { Area } from "@/components/layout/area";
import { ConversationNav } from "@/components/sidebar/conversation-nav";
import { ScheduledLink } from "@/components/sidebar/scheduled-link";
import { SearchLink } from "@/components/sidebar/search-link";
import { SIDEBAR_LINK } from "@/components/sidebar/sidebar-link";
import { SwitcherButton } from "@/components/sidebar/switcher-button";
import { ThreadsLink } from "@/components/sidebar/threads-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { canEditSpaceSettings, canInvite, canManageBots } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { OwnStatus } from "./own-status";
import { SpaceIcon } from "./space-icon";

// The sidebar of the active Space: its name, the person's own conversations and the navigation, as far as the person's
// role allows it.
export function SpaceSidebar({ space }: { space: Space }) {
  const messages = useMessages();
  const params = { slug: space.slug };
  const role = space.membership.role;
  // On the member list already, the way to the colors adds no step to the history.
  const onMembers = useMatchRoute()({ to: "/s/$slug/members", params }) !== false;
  // The groups of the Space stay loaded while it is open: whether a new message mentions the person through a group
  // decides its counter (specification 3.21). Without them, the counters ask the server.
  useQuery(groupQueries.list(space.id));
  return (
    <aside
      className="nav-scope flex min-h-0 flex-1 flex-col bg-background"
      data-testid="space-sidebar"
      data-role={role}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-3 border-b border-border px-4">
        <SpaceIcon id={space.id} name={space.name} icon={space.icon} src={space.iconUrl} size="sm" />
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-label" data-testid="space-name">
            {space.name}
          </p>
          <p className="truncate text-caption text-muted">{messages.roles[role]}</p>
        </div>
        <OwnStatus space={space} />
        <Link
          to="/s/$slug/members"
          params={params}
          search={{ profile: "colors" }}
          replace={onMembers}
          aria-label={messages.space.nav.colors}
          title={messages.space.nav.colors}
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          data-testid="space-colors-link"
        >
          <Palette aria-hidden="true" />
        </Link>
      </header>
      <nav aria-label={space.name} className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-3 pt-3 pb-3">
        <div className="flex flex-col gap-1">
          <SwitcherButton />
          <SearchLink space={space} />
          <ThreadsLink space={space} />
          <ScheduledLink space={space} />
        </div>
        {/* The list fails on its own: the administration below it stays reachable. */}
        <Area
          pending={
            <p role="status" className="px-3 text-caption text-muted" data-testid="conversation-nav-pending">
              {messages.loading}
            </p>
          }
          fallback={(_error, retry) => (
            <div role="alert" className="flex flex-col items-start gap-2 px-3" data-testid="conversation-nav-error">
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
        <div className="flex flex-col gap-2">
          <p className="px-3 text-caption text-muted">{messages.space.nav.manage}</p>
          <ul className="flex flex-col gap-1">
            <li>
              <Link to="/s/$slug/members" params={params} className={SIDEBAR_LINK} data-testid="nav-members">
                <Users aria-hidden="true" />
                {messages.space.nav.members}
              </Link>
            </li>
            <li>
              <Link to="/s/$slug/groups" params={params} className={SIDEBAR_LINK} data-testid="nav-groups">
                <UsersRound aria-hidden="true" />
                {messages.space.nav.groups}
              </Link>
            </li>
            {canInvite(role, space.settings) && (
              <li>
                <Link to="/s/$slug/invitations" params={params} className={SIDEBAR_LINK} data-testid="nav-invitations">
                  <MailPlus aria-hidden="true" />
                  {messages.space.nav.invitations}
                </Link>
              </li>
            )}
            {canManageBots(role, space.settings) && (
              <li>
                <Link
                  to="/s/$slug/integrations"
                  params={params}
                  className={SIDEBAR_LINK}
                  data-testid="nav-integrations"
                >
                  <Bot aria-hidden="true" />
                  {messages.space.nav.integrations}
                </Link>
              </li>
            )}
            {canEditSpaceSettings(role) && (
              <li>
                <Link to="/s/$slug/settings" params={params} className={SIDEBAR_LINK} data-testid="nav-settings">
                  <Settings aria-hidden="true" />
                  {messages.space.nav.settings}
                </Link>
              </li>
            )}
          </ul>
        </div>
      </nav>
    </aside>
  );
}
