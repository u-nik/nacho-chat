import { useSuspenseQuery } from "@tanstack/react-query";
import { PictureField } from "@/components/picture/picture-field";
import { SpaceIcon } from "@/components/space/space-icon";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import { useSpaceIconControl } from "./use-space-icon-control";

// A picture as the Space's icon; it takes precedence over the emoji.
export function SpacePicture({ spaceId }: { spaceId: string }) {
  const texts = useMessages().settings;
  const { data: space } = useSuspenseQuery(spaceQueries.detail(spaceId));
  const control = useSpaceIconControl(spaceId);
  return (
    <PictureField
      label={texts.picture}
      hint={texts.pictureHint}
      preview={<SpaceIcon id={space.id} name={space.name} icon={space.icon} src={space.iconUrl} size="lg" />}
      hasPicture={space.iconUrl !== null}
      control={control}
      testId="settings-picture"
    />
  );
}
