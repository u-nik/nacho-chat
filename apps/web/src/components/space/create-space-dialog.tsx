import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import { CreateSpaceForm } from "./create-space-form";

interface CreateSpaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Focus target on closing if the opening button is gone: its drawer closed, or canCreateSpaces was lost meanwhile.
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
      size="xl"
      testId="create-space-dialog"
      fallbackFocus={fallbackFocus}
    >
      <CreateSpaceForm />
    </FormDialog>
  );
}
