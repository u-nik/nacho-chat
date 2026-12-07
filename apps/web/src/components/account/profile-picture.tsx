import { PictureField } from "@/components/picture/picture-field";
import { useMessages } from "@/messages";
import { Avatar } from "./avatar";
import { useAvatarControl } from "./use-avatar-control";
import { useSignedInAccount } from "./use-signed-in-account";

// Das Bild des Accounts, das in allen Spaces neben dem Namen steht.
export function ProfilePicture() {
  const texts = useMessages().profile;
  const account = useSignedInAccount();
  const control = useAvatarControl();
  return (
    <PictureField
      label={texts.picture}
      hint={texts.pictureHint}
      preview={<Avatar name={account.name} src={account.avatarUrl} size="lg" />}
      hasPicture={account.avatarUrl !== null}
      control={control}
      testId="profile-picture"
    />
  );
}
