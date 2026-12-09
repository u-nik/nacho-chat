import { Avatar } from "@/components/account/avatar";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { PictureField } from "@/components/picture/picture-field";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";
import { DisplayNameForm } from "./display-name-form";
import { useDisplayNameForm } from "./use-display-name-form";
import { useMemberAvatarControl } from "./use-member-avatar-control";

interface MemberProfileProps {
  space: Space;
  member: Member;
}

// The content of the dialog "Your profile in this Space": the picture, which takes effect immediately, and the display
// name, which saving takes over and closes the dialog. While one of them is saving, the other waits and the dialog stays
// open, so that the outcome has a place to show.
export function MemberProfile({ space, member }: MemberProfileProps) {
  const texts = useMessages().members.profile;
  const picture = useMemberAvatarControl(space, member);
  const name = useDisplayNameForm(space, member, picture.busy);
  useFormDialogGuard({ dirty: name.dirty, busy: name.busy || picture.busy });
  return (
    <div className="flex flex-col gap-6">
      {/* The preview shows the picture that applies; only one of the Space's own can be removed. */}
      <PictureField
        label={texts.picture}
        hint={texts.pictureHint}
        preview={<Avatar name={member.name} src={member.avatarUrl} size="lg" />}
        hasPicture={member.spaceAvatar}
        control={picture}
        disabled={name.busy}
        testId="member-picture"
      />
      <DisplayNameForm form={name} waiting={picture.busy} />
    </div>
  );
}
