import { Avatar } from "@/components/account/avatar";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { PictureField } from "@/components/picture/picture-field";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";
import { MemberProfileForm } from "./member-profile-form";
import { SpaceColors } from "./space-colors";
import { useMemberAvatarControl } from "./use-member-avatar-control";
import { useMemberProfileForm } from "./use-member-profile-form";

interface MemberProfileProps {
  space: Space;
  member: Member;
  // Opened from the Space's header in the sidebar: focus starts at the colors.
  atColors: boolean;
}

// While the picture or the fields are saving, the other waits and the dialog stays open: the outcome needs its place.
export function MemberProfile({ space, member, atColors }: MemberProfileProps) {
  const texts = useMessages().members.profile;
  const picture = useMemberAvatarControl(space, member);
  const form = useMemberProfileForm(space, member, picture.busy);
  useFormDialogGuard({ dirty: form.dirty, busy: form.busy || picture.busy });
  return (
    <div className="flex flex-col gap-6">
      {/* The preview shows the picture that applies; only one of the Space's own can be removed. */}
      <PictureField
        label={texts.picture}
        hint={texts.pictureHint}
        preview={<Avatar id={member.id} name={member.name} src={member.avatarUrl} size="lg" />}
        hasPicture={member.spaceAvatar}
        control={picture}
        disabled={form.busy}
        testId="member-picture"
      />
      <SpaceColors space={space} autoFocus={atColors} />
      <MemberProfileForm form={form} waiting={picture.busy} />
    </div>
  );
}
