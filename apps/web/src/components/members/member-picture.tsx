import { Avatar } from "@/components/account/avatar";
import { PictureField } from "@/components/picture/picture-field";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";
import { useMemberAvatarControl } from "./use-member-avatar-control";

interface MemberPictureProps {
  space: Space;
  member: Member;
}

// The person's own picture in a Space, which appears there instead of the one from the profile. The preview shows the
// picture that applies; only one of their own can be removed.
export function MemberPicture({ space, member }: MemberPictureProps) {
  const texts = useMessages().members.profile;
  const control = useMemberAvatarControl(space, member);
  return (
    <PictureField
      label={texts.picture}
      hint={texts.pictureHint}
      preview={<Avatar name={member.name} src={member.avatarUrl} size="lg" />}
      hasPicture={member.spaceAvatar}
      control={control}
      testId="member-picture"
    />
  );
}
