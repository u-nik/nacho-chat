import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CreateChannelForm } from "./create-channel-form";

interface CreateChannelDialogProps {
  space: Space;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: members can lose the right to create
  // channels while the dialog is open (membersMayCreateChannels).
  fallbackFocus: () => HTMLElement | null;
}

export function CreateChannelDialog({ space, open, onOpenChange, fallbackFocus }: CreateChannelDialogProps) {
  const texts = useMessages().channel.create;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      size="xl"
      testId="create-channel-dialog"
      fallbackFocus={fallbackFocus}
    >
      <CreateChannelForm space={space} />
    </FormDialog>
  );
}
