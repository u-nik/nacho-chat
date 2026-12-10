import { Link } from "@tanstack/react-router";
import { Bot, MailPlus, Settings, TriangleAlert, Users } from "lucide-react";
import { Area } from "@/components/layout/area";
import { ConversationNav } from "@/components/sidebar/conversation-nav";
import { SearchLink } from "@/components/sidebar/search-link";
import { SIDEBAR_LINK } from "@/components/sidebar/sidebar-link";
import { SwitcherButton } from "@/components/sidebar/switcher-button";
import { ThreadsLink } from "@/components/sidebar/threads-link";
import { Button } from "@/components/ui/button";
import { canEditSpaceSettings, canInvite, canManageBots } from "@/lib/permissions";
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
  return (
    <aside
      className="flex shrink-0 flex-col border-b border-border bg-background md:min-h-0 md:flex-1 md:border-b-0"
      data-testid="space-sidebar"
      data-role={role}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-3 px-4 md:border-b md:border-border">
        <SpaceIcon name={space.name} icon={space.icon} src={space.iconUrl} size="sm" />
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-label" data-testid="space-name">
            {space.name}
          </p>
          <p className="truncate text-caption text-muted">{messages.roles[role]}</p>
        </div>
        <OwnStatus space={space} />
      </header>
      <nav aria-label={space.name} className="flex min-h-0 flex-col gap-4 overflow-auto px-3 pb-3 md:flex-1 md:pt-3">
        <div className="flex flex-col gap-1">
          <SwitcherButton />
          <SearchLink space={space} />
          <ThreadsLink space={space} />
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
          <p className="hidden px-3 text-caption text-muted md:block">{messages.space.nav.manage}</p>
          <ul className="flex gap-1 md:flex-col">
            <li>
              <Link to="/s/$slug/members" params={params} className={SIDEBAR_LINK} data-testid="nav-members">
                <Users aria-hidden="true" />
                {messages.space.nav.members}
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
