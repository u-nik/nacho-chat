import { Link } from "@tanstack/react-router";
import { AtSign, MessageSquare, Pencil, UserRoundCog } from "lucide-react";
import { useComposerHere } from "@/components/composer/composer-place";
import { useDirectWith } from "@/components/direct/use-direct-with";
import { Button, buttonVariants } from "@/components/ui/button";
import { grantComposerFocus } from "@/lib/composer-focus";
import { type ProfileSubject, profileActions } from "@/lib/profile-card";
import { useMessages } from "@/messages";
import type { Role, Space } from "@/types";

interface ProfileActionsProps {
  space: Space;
  member: ProfileSubject;
  // Missing until the member is loaded.
  role: Role | undefined;
  inMemberList: boolean;
  // Closes the card and the dialog around it; `then` runs once both are gone.
  onLeave: (then?: () => void) => void;
}

// What the profile card leads to: writing to the person, naming them where one is writing, and for oneself and whoever
// manages members, the member list.
export function ProfileActions({ space, member, role, inMemberList, onLeave }: ProfileActionsProps) {
  const texts = useMessages().profileCard;
  const composer = useComposerHere();
  const direct = useDirectWith(space, () => onLeave(grantComposerFocus));
  const actions = profileActions(space.membership, { ...member, role }, composer !== null);
  const manage = actions.manage && !inMemberList;
  if (!actions.message && !actions.mention && !actions.edit && !manage) {
    return null;
  }
  const link = buttonVariants({ variant: "secondary", size: "sm" });
  return (
    <div className="flex flex-wrap gap-2" data-testid="profile-actions">
      {actions.message && (
        <Button size="sm" disabled={direct.busy} onClick={() => direct.open(member.id)} data-testid="profile-message">
          <MessageSquare aria-hidden="true" />
          {texts.message}
        </Button>
      )}
      {actions.mention && composer !== null && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onLeave(() => composer.mention({ kind: "member", id: member.id, name: member.name }))}
          data-testid="profile-mention"
        >
          <AtSign aria-hidden="true" />
          {texts.mention}
        </Button>
      )}
      {actions.edit && (
        <Link
          to="/s/$slug/members"
          params={{ slug: space.slug }}
          search={{ profile: "details" }}
          replace={inMemberList}
          className={link}
          onClick={() => onLeave()}
          data-testid="profile-edit"
        >
          <Pencil aria-hidden="true" />
          {texts.edit}
        </Link>
      )}
      {manage && (
        <Link
          to="/s/$slug/members"
          params={{ slug: space.slug }}
          className={link}
          onClick={() => onLeave()}
          data-testid="profile-manage"
        >
          <UserRoundCog aria-hidden="true" />
          {texts.manage}
        </Link>
      )}
    </div>
  );
}
