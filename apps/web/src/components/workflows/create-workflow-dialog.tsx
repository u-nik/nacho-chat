import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CreateWorkflowForm } from "./create-workflow-form";

interface CreateWorkflowDialogProps {
  space: Space;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: the right to manage bots can be lost
  // while the dialog is open (membersMayManageBots).
  fallbackFocus: () => HTMLElement | null;
}

export function CreateWorkflowDialog({ space, open, onOpenChange, fallbackFocus }: CreateWorkflowDialogProps) {
  const texts = useMessages().workflows.form;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      size="xl"
      testId="create-workflow-dialog"
      fallbackFocus={fallbackFocus}
    >
      <CreateWorkflowForm space={space} />
    </FormDialog>
  );
}
