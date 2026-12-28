import type { ComponentProps } from "react";
import { Avatar } from "@/components/account/avatar";
import type { ProfileSubject } from "@/lib/profile-card";
import { cn } from "@/lib/utils";
import { ProfileTrigger } from "./profile-trigger";

interface MemberPictureProps extends Pick<ComponentProps<typeof Avatar>, "size"> {
  member: ProfileSubject;
  inMemberList?: boolean;
  className?: string;
}

// The picture of a member next to their name (MemberName): both open the same profile card.
export function MemberPicture({ member, size, inMemberList = false, className }: MemberPictureProps) {
  return (
    <ProfileTrigger
      member={member}
      secondary
      inMemberList={inMemberList}
      className={cn("touch-target shrink-0 rounded-full", className)}
      data-testid="open-profile-picture"
    >
      <Avatar id={member.id} name={member.name} src={member.avatarUrl ?? null} size={size ?? "md"} />
    </ProfileTrigger>
  );
}
