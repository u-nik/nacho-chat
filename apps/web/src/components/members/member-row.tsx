import { Ban } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/format";
import { guestLastDay } from "@/lib/invitations";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { hasMemberActions, memberActions } from "@/lib/roles";
import { useLocale, useMessages } from "@/messages";
import type { Member, Space, SpaceRole } from "@/types";
import { BotBadge } from "./bot-badge";
import { CustomStatusMark } from "./custom-status-mark";
import { ExternalMark } from "./external-mark";
import { MemberMenu } from "./member-menu";
import { MemberPresence } from "./member-presence";
import { RoleBadge } from "./role-badge";
import type { MemberActionHandlers } from "./use-member-actions";

interface MemberRowProps {
  space: Space;
  member: Member;
  // The roles of the Space, as far as they are loaded.
  roles: readonly SpaceRole[] | undefined;
  handlers: MemberActionHandlers;
  onRename: (member: Member) => void;
}

export function MemberRow({ space, member, roles, handlers, onRename }: MemberRowProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.members;
  const self = member.id === space.membership.memberId;
  const name = memberLabel(member, texts.deletedAccount);
  const allowed = memberActions(space, member, roles);
  return (
    <li
      className="flex items-center gap-3 px-4 py-3"
      data-testid="member-row"
      data-member-id={member.id}
      data-name={name}
      data-self={self}
      data-status={member.status}
    >
      <Avatar id={member.id} name={member.name} src={member.avatarUrl} />
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="flex items-center gap-2 text-label">
          <span className="truncate" data-testid="member-name">
            {name}
          </span>
          {self && <Badge variant="accent">{texts.you}</Badge>}
          <BotBadge kind={member.kind} />
          <ExternalMark space={externalSpaceOf(member)} />
          {/* Somebody of another Space has no status here (3.27). */}
          {member.status === "active" && member.kind !== "external" && (
            <MemberPresence spaceId={space.id} memberId={member.id} />
          )}
          <CustomStatusMark status={member.customStatus} />
        </p>
        {/* Bots, removed members and deleted accounts have no address, and a guest sees only their own: then
            nothing appears here, not even "unknown". */}
        {member.email != null && (
          <p className="truncate text-caption text-muted" data-testid="member-email">
            {member.email}
          </p>
        )}
        {/* Only whoever manages guests and the guest themselves learn when a guest's membership ends. */}
        {member.role === "guest" && member.guestUntil != null && (
          <p
            className="truncate text-caption text-muted"
            data-testid="member-guest-until"
            data-guest-until={member.guestUntil}
          >
            {texts.guestUntil(formatDate(locale, guestLastDay(member.guestUntil)))}
          </p>
        )}
      </div>
      {member.status !== "active" && (
        <Badge variant="warning" data-testid="member-status">
          <Ban aria-hidden="true" />
          {texts.status[member.status]}
        </Badge>
      )}
      {/* Somebody of another Space holds no role here: their Space's name says who they are. */}
      {member.kind !== "external" && <RoleBadge role={member.role} customRole={member.customRole} />}
      <div className="flex size-8 shrink-0 items-center justify-center">
        {hasMemberActions(allowed) && (
          <MemberMenu
            member={member}
            name={name}
            allowed={allowed}
            handlers={handlers}
            onRename={() => onRename(member)}
          />
        )}
      </div>
    </li>
  );
}
