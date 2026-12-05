import { Link } from "@tanstack/react-router";
import { MailPlus, Settings, Users } from "lucide-react";
import { canEditSpaceSettings, canInvite } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { SpaceIcon } from "./space-icon";

const NAV_LINK =
  "flex h-9 items-center gap-2 rounded-control px-3 text-label text-muted transition-colors hover:bg-surface-raised hover:text-foreground aria-[current=page]:bg-surface-raised aria-[current=page]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0";

// Die Seitenleiste des aktiven Space: sein Name und die Navigation, soweit die eigene Rolle sie erlaubt.
export function SpaceSidebar({ space }: { space: Space }) {
  const messages = useMessages();
  const params = { slug: space.slug };
  const role = space.membership.role;
  return (
    <aside
      className="flex shrink-0 flex-col border-b border-border bg-background md:w-64 md:border-r md:border-b-0"
      data-testid="space-sidebar"
      data-role={role}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-3 px-4 md:border-b md:border-border">
        <SpaceIcon name={space.name} icon={space.icon} size="sm" />
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-label" data-testid="space-name">
            {space.name}
          </p>
          <p className="truncate text-caption text-muted">{messages.roles[role]}</p>
        </div>
      </header>
      {/* Channels und Direktnachrichten (M2) stehen in dieser Spalte über der Verwaltung. */}
      <nav aria-label={space.name} className="flex min-h-0 flex-col gap-2 overflow-auto px-3 pb-3 md:flex-1 md:pt-3">
        <p className="hidden px-3 text-caption text-muted md:block">{messages.space.nav.manage}</p>
        <ul className="flex gap-1 md:flex-col">
          <li>
            <Link to="/s/$slug/members" params={params} className={NAV_LINK} data-testid="nav-members">
              <Users aria-hidden="true" />
              {messages.space.nav.members}
            </Link>
          </li>
          {canInvite(role, space.settings) && (
            <li>
              <Link to="/s/$slug/invitations" params={params} className={NAV_LINK} data-testid="nav-invitations">
                <MailPlus aria-hidden="true" />
                {messages.space.nav.invitations}
              </Link>
            </li>
          )}
          {canEditSpaceSettings(role) && (
            <li>
              <Link to="/s/$slug/settings" params={params} className={NAV_LINK} data-testid="nav-settings">
                <Settings aria-hidden="true" />
                {messages.space.nav.settings}
              </Link>
            </li>
          )}
        </ul>
      </nav>
    </aside>
  );
}
