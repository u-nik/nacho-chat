import { memberLabel } from "@/lib/members";
import type { ProfileSubject } from "@/lib/profile-card";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { ProfileTrigger } from "./profile-trigger";

// The area for a finger around the name. `row`: above a message only the row's own room, so that a tap on the text before
// it means that message; the picture next to the name opens the same card and takes a finger in full.
const TOUCH = {
  around: "touch-target",
  row: "touch-target-up [--spacing-touch:--spacing(8)]",
  none: "",
} as const;

interface MemberNameProps {
  member: ProfileSubject;
  // What stands here, if it is more than the name: "Anna (you)".
  shown?: string;
  inMemberList?: boolean;
  // Another name of the same person stands right before it.
  secondary?: boolean;
  touch?: keyof typeof TOUCH;
  className?: string;
  testId: string;
}

// The name of a member as a button that opens their profile card; too long for its line, it is cut off.
export function MemberName({
  member,
  shown,
  inMemberList = false,
  secondary = false,
  touch = "around",
  className,
  testId,
}: MemberNameProps) {
  const messages = useMessages();
  const name = shown ?? memberLabel(member, messages.members.deletedAccount);
  return (
    <ProfileTrigger
      member={member}
      shown={name}
      inMemberList={inMemberList}
      secondary={secondary}
      // The area for a finger lies around the button, which therefore does not cut anything off itself.
      className={cn("min-w-0 [button&]:hover:underline", TOUCH[touch], className)}
      data-testid={testId}
    >
      <span className="block truncate">{name}</span>
    </ProfileTrigger>
  );
}
