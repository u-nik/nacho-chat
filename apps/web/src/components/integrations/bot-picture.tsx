import { Avatar } from "@/components/account/avatar";
import { PictureField } from "@/components/picture/picture-field";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";
import { useBotPictureControl } from "./use-bot-picture-control";

// The picture of a bot: it applies at once, next to everything the bot writes.
export function BotPicture({ space, bot }: { space: Space; bot: Bot }) {
  const texts = useMessages().integrations.edit;
  const control = useBotPictureControl(space, bot);
  return (
    <PictureField
      label={texts.picture}
      hint={texts.pictureHint}
      preview={<Avatar id={bot.id} name={bot.name} src={bot.avatarUrl} size="lg" />}
      hasPicture={bot.avatarUrl !== null}
      control={control}
      testId="bot-picture"
    />
  );
}
