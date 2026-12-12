import { Link, useMatchRoute } from "@tanstack/react-router";
import { Bot, ChevronDown, MailPlus, Palette, Settings, Users, UsersRound } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { canEditSpaceSettings, canInvite, canManageBots } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// The Space's name opens its menu: the administration, as far as the person's role allows it, and their own colors.
export function SpaceMenu({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.space.nav;
  const params = { slug: space.slug };
  const role = space.membership.role;
  // On the member list already, the way to the colors adds no step to the history.
  const onMembers = useMatchRoute()({ to: "/s/$slug/members", params }) !== false;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={messages.space.menu(space.name)}
        className="flex max-w-full min-w-0 items-center gap-1 self-start rounded-control text-left pointer-coarse:min-h-touch pointer-coarse:min-w-touch"
        data-testid="space-menu"
      >
        <span className="truncate text-heading" data-testid="space-name">
          {space.name}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72" data-testid="space-menu-content">
        <DropdownMenuItem asChild>
          <Link to="/s/$slug/members" params={params} data-testid="nav-members">
            <Users aria-hidden="true" />
            {texts.members}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/s/$slug/groups" params={params} data-testid="nav-groups">
            <UsersRound aria-hidden="true" />
            {texts.groups}
          </Link>
        </DropdownMenuItem>
        {canInvite(role, space.settings) && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/invitations" params={params} data-testid="nav-invitations">
              <MailPlus aria-hidden="true" />
              {texts.invitations}
            </Link>
          </DropdownMenuItem>
        )}
        {canManageBots(role, space.settings) && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/integrations" params={params} data-testid="nav-integrations">
              <Bot aria-hidden="true" />
              {texts.integrations}
            </Link>
          </DropdownMenuItem>
        )}
        {canEditSpaceSettings(role) && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/settings" params={params} data-testid="nav-settings">
              <Settings aria-hidden="true" />
              {texts.settings}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link
            to="/s/$slug/members"
            params={params}
            search={{ profile: "colors" }}
            replace={onMembers}
            data-testid="space-colors-link"
          >
            <Palette aria-hidden="true" />
            {texts.colors}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
