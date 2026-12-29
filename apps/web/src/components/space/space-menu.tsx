import { Link, useMatchRoute } from "@tanstack/react-router";
import {
  AtSign,
  Bell,
  Bot,
  CheckCheck,
  ChevronDown,
  Link2,
  Mail,
  Palette,
  ScrollText,
  SlidersHorizontal,
  Smile,
  Tag,
  Users,
  Workflow,
} from "lucide-react";
import { useMarkRead } from "@/components/conversation/use-mark-read";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { can, canInvite, seesWholeSpace } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useSpaceUnread } from "./use-space-unread";

// The Space's name opens its menu: the administration, as far as the person's role allows it, marking everything
// as read, and what is theirs alone: what they hear of, and their colors.
export function SpaceMenu({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.space.nav;
  const params = { slug: space.slug };
  const role = space.membership.role;
  const unread = useSpaceUnread(space);
  const markRead = useMarkRead(space);
  // On the member list already, the way to the colors adds no step to the history.
  const onMembers = useMatchRoute()({ to: "/s/$slug/members", params }) !== false;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={messages.space.menu({ name: space.name })}
        // On a touch screen the area for a finger grows, not the button, so that the status stays right below the name:
        // upward, as the status's grows downward, and the two do not overlap.
        className="flex max-w-full min-w-0 touch-target-up items-center gap-1 self-start rounded-control text-left"
        data-testid="space-menu"
      >
        <span className="truncate text-heading" data-testid="space-name">
          {space.name}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64" data-testid="space-menu-content">
        <DropdownMenuItem asChild>
          <Link to="/s/$slug/members" params={params} data-testid="nav-members">
            <Users aria-hidden="true" />
            {texts.members}
          </Link>
        </DropdownMenuItem>
        {/* The groups of the Space are not a guest's to see (3.3). */}
        {seesWholeSpace(role) && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/groups" params={params} data-testid="nav-groups">
              <AtSign aria-hidden="true" />
              {texts.groups}
            </Link>
          </DropdownMenuItem>
        )}
        {/* The emoji of the Space (3.28): everybody but a guest sees them here, and whoever may adds and removes. */}
        {seesWholeSpace(role) && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/emoji" params={params} data-testid="nav-emoji">
              <Smile aria-hidden="true" />
              {texts.emoji}
            </Link>
          </DropdownMenuItem>
        )}
        {canInvite(space) && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/invitations" params={params} data-testid="nav-invitations">
              <Mail aria-hidden="true" />
              {texts.invitations}
            </Link>
          </DropdownMenuItem>
        )}
        {can(space, "integrations.manage") && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/integrations" params={params} data-testid="nav-integrations">
              <Bot aria-hidden="true" />
              {texts.integrations}
            </Link>
          </DropdownMenuItem>
        )}
        {can(space, "integrations.manage") && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/workflows" params={params} data-testid="nav-workflows">
              <Workflow aria-hidden="true" />
              {texts.workflows}
            </Link>
          </DropdownMenuItem>
        )}
        {/* Channels shared with other Spaces (3.27): whoever may shares, accepts and ends them. */}
        {can(space, "channels.share") && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/shared-channels" params={params} data-testid="nav-shared-channels">
              <Link2 aria-hidden="true" />
              {texts.sharedChannels}
            </Link>
          </DropdownMenuItem>
        )}
        {can(space, "space.manage") && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/roles" params={params} data-testid="nav-roles">
              <Tag aria-hidden="true" />
              {texts.roles}
            </Link>
          </DropdownMenuItem>
        )}
        {/* Whoever looks after the Space finds the audit log in its settings. */}
        {can(space, "audit.read") && !can(space, "space.manage") && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/audit-log" params={params} data-testid="nav-audit-log">
              <ScrollText aria-hidden="true" />
              {texts.auditLog}
            </Link>
          </DropdownMenuItem>
        )}
        {can(space, "space.manage") && (
          <DropdownMenuItem asChild>
            <Link to="/s/$slug/settings" params={params} data-testid="nav-settings">
              <SlidersHorizontal aria-hidden="true" />
              {texts.settings}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {unread && (
          <DropdownMenuItem onSelect={() => void markRead.everything()} data-testid="space-mark-read">
            <CheckCheck aria-hidden="true" />
            {messages.markRead.allItem}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link to="/s/$slug/notifications" params={params} data-testid="nav-notifications">
            <Bell aria-hidden="true" />
            {texts.notifications}
          </Link>
        </DropdownMenuItem>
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
