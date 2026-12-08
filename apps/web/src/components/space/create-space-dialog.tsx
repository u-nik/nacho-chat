import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import { CreateSpaceForm } from "./create-space-form";

interface CreateSpaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: without the right to create Spaces
  // (canCreateSpaces), which the account can lose while the dialog is open.
  fallbackFocus: () => HTMLElement | null;
}

export function CreateSpaceDialog({ open, onOpenChange, fallbackFocus }: CreateSpaceDialogProps) {
  const messages = useMessages();
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={messages.createSpace.title}
      description={messages.createSpace.description}
      testId="create-space-dialog"
      fallbackFocus={fallbackFocus}
    >
      <CreateSpaceForm />
    </FormDialog>
  );
}
