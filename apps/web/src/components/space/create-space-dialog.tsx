import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import { CreateSpaceForm } from "./create-space-form";

interface CreateSpaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreateSpaceDialog({ open, onOpenChange }: CreateSpaceDialogProps) {
  const messages = useMessages();
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={messages.createSpace.title}
      description={messages.createSpace.description}
      testId="create-space-dialog"
    >
      <CreateSpaceForm />
    </FormDialog>
  );
}
