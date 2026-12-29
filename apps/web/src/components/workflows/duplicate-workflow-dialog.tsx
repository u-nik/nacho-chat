import { FormDialog } from "@/components/form/form-dialog";
import { proposedCopyName } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { CreateWorkflowForm } from "./create-workflow-form";

interface DuplicateWorkflowDialogProps {
  space: Space;
  workflow: Workflow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// "Duplicate": a draft from a copy of the workflow, with a name that says so and the bot the person chooses, which
// then opens in the editor (3.25).
export function DuplicateWorkflowDialog({ space, workflow, open, onOpenChange }: DuplicateWorkflowDialogProps) {
  const texts = useMessages().workflows.duplicate;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      size="xl"
      testId="duplicate-workflow-dialog"
    >
      <CreateWorkflowForm space={space} copyOf={workflow} copyName={proposedCopyName(workflow.name, texts.name)} />
    </FormDialog>
  );
}
