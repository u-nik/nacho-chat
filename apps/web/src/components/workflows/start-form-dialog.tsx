import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Form, Space } from "@/types";
import { FormAnswersForm } from "./form-answers-form";
import type { StartWorkflow } from "./use-start-workflow";
import { WorkflowFormDialog } from "./workflow-form-dialog";

interface StartFormDialogProps {
  space: Space;
  // A start of its own, apart from the composer's: what it fails on stands in the dialog. It outlives the dialog, so that
  // the same answers sent again after a failure are the same start.
  start: StartWorkflow;
  // The workflow to start, with the form it begins with; null while the dialog is closed.
  workflow: ChannelWorkflow | null;
  form: Form | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// A workflow that begins with a form starts from this dialog: its answers go with the start (specification 3.25). The
// server checks them; what it refuses stands at its field.
export function StartFormDialog({ space, start, workflow, form, open, onOpenChange }: StartFormDialogProps) {
  return (
    <WorkflowFormDialog open={open} onOpenChange={onOpenChange} form={form} testId="start-form-dialog">
      {workflow !== null && form !== null && (
        <StartFormContent space={space} start={start} workflow={workflow} form={form} />
      )}
    </WorkflowFormDialog>
  );
}

function StartFormContent({
  space,
  start,
  workflow,
  form,
}: {
  space: Space;
  start: StartWorkflow;
  workflow: ChannelWorkflow;
  form: Form;
}) {
  const texts = useMessages().workflows.answers;
  const close = useCloseFormDialog();
  return (
    <FormAnswersForm
      space={space}
      form={form}
      submitLabel={texts.start}
      busyLabel={texts.starting}
      busy={start.running || start.succeeded}
      error={start.error}
      onSubmit={(answers) => start.start(workflow, answers, close)}
      onEdit={() => {
        if (start.error != null) {
          start.dismiss();
        }
      }}
    />
  );
}
