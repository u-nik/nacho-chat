import { Avatar } from "@/components/account/avatar";
import { MemberPresence } from "@/components/members/member-presence";
import { otherParticipants } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import type { Conversation, Space } from "@/types";

interface ConversationAvatarProps {
  space: Space;
  conversation: Conversation;
  // `sm` in the list of all direct messages, whose entries have two lines.
  size?: "xs" | "sm";
}

// Whom a direct message is with: the counterpart's avatar with their presence at its corner, or for a group two small
// avatars, one over the other. A counterpart who is no longer active is gray and dimmed. 24 px wide with -4 px on either
// side, so that the names line up with those next to a 16 px icon; as `sm` 32 px.
export function ConversationAvatar({ space, conversation, size = "xs" }: ConversationAvatarProps) {
  const others = otherParticipants(conversation, space.membership.memberId);
  const [first, second] = others;
  if (first === undefined) {
    return null;
  }
  const small = size === "xs";
  if (conversation.kind === "group_dm" && second !== undefined) {
    const each = small ? "2xs" : "xs";
    return (
      <span
        aria-hidden="true"
        className={cn("relative shrink-0", small ? "-mx-1 size-6" : "size-8")}
        data-testid="conversation-avatar"
      >
        <Avatar
          id={first.id}
          name={first.name}
          src={first.avatarUrl}
          size={each}
          // The one in front covers its middle.
          letters={0}
          className={cn("absolute top-0 left-0", first.status !== "active" && "opacity-50 grayscale")}
        />
        <Avatar
          id={second.id}
          name={second.name}
          src={second.avatarUrl}
          size={each}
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
    <span className={cn("relative flex shrink-0", small && "-mx-1")} data-testid="conversation-avatar">
      <Avatar
        id={first.id}
        name={first.name}
        src={first.avatarUrl}
        size={size}
        className={cn(!active && "opacity-50 grayscale")}
      />
      {/* The entries of a menu size their icons at 16 px (ChannelGroupSection); the moon for away keeps its 10 px (`>`
          outranks it, being later). */}
      {present && (
        <MemberPresence
          spaceId={space.id}
          memberId={first.id}
          badge
          className="absolute -right-1 -bottom-1 [&>svg]:size-2.5"
        />
      )}
    </span>
  );
}
