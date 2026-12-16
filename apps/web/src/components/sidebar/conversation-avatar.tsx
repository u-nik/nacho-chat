import { Avatar } from "@/components/account/avatar";
import { MemberPresence } from "@/components/members/member-presence";
import { otherParticipants } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import type { Conversation, Space } from "@/types";

interface ConversationAvatarProps {
  space: Space;
  conversation: Conversation;
}

// Whom a direct message is with: the counterpart's avatar with their presence at its corner, or for a group two small
// avatars, one over the other. A counterpart who is no longer active is gray and dimmed. 24 px wide with -4 px on either
// side, so that the names line up with those next to a 16 px icon.
export function ConversationAvatar({ space, conversation }: ConversationAvatarProps) {
  const others = otherParticipants(conversation, space.membership.memberId);
  const [first, second] = others;
  if (first === undefined) {
    return null;
  }
  if (conversation.kind === "group_dm" && second !== undefined) {
    return (
      <span aria-hidden="true" className="relative -mx-1 size-6 shrink-0" data-testid="conversation-avatar">
        <Avatar
          id={first.id}
          name={first.name}
          src={first.avatarUrl}
          size="2xs"
          className={cn("absolute top-0 left-0", first.status !== "active" && "opacity-50 grayscale")}
        />
        <Avatar
          id={second.id}
          name={second.name}
          src={second.avatarUrl}
          size="2xs"
          className={cn(
            "absolute right-0 bottom-0 ring-2 ring-surface",
            second.status !== "active" && "opacity-50 grayscale",
          )}
        />
      </span>
    );
  }
  const active = first.status === "active";
  // Somebody of another Space has no status here (3.27).
  const present = active && first.kind !== "external";
  return (
    <span className="relative -mx-1 flex shrink-0" data-testid="conversation-avatar">
      <Avatar
        id={first.id}
        name={first.name}
        src={first.avatarUrl}
        size="xs"
        letters={1}
        className={cn(!active && "opacity-50 grayscale")}
      />
      {present && (
        <MemberPresence spaceId={space.id} memberId={first.id} badge className="absolute -right-1 -bottom-1" />
      )}
    </span>
  );
}
