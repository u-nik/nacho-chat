import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CreateChannelForm } from "./create-channel-form";

interface CreateChannelDialogProps {
  space: Space;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreateChannelDialog({ space, open, onOpenChange }: CreateChannelDialogProps) {
  const texts = useMessages().channel.create;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      testId="create-channel-dialog"
    >
      <CreateChannelForm space={space} />
    </FormDialog>
  );
}
