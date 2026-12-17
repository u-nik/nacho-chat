import { useCloseFormDialog } from "@/components/form/form-dialog-context";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Form, Space } from "@/types";
import { FormAnswersForm } from "./form-answers-form";
import type { StartWorkflow } from "./use-start-workflow";
import { WorkflowFormDialog } from "./workflow-form-dialog";

interface StartFormDialogProps {
  space: Space;
  // Apart from the composer's and outliving the dialog: the same answers sent again after a failure are one start.
  start: StartWorkflow;
  // The workflow to start, with the form it begins with; null while the dialog is closed.
  workflow: ChannelWorkflow | null;
  form: Form | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog has disappeared.
  fallbackFocus: () => HTMLElement | null;
}

// A workflow that begins with a form starts from this dialog, its answers with the start (specification 3.25).
export function StartFormDialog({
  space,
  start,
  workflow,
  form,
  open,
  onOpenChange,
  fallbackFocus,
}: StartFormDialogProps) {
  return (
    <WorkflowFormDialog
      open={open}
      onOpenChange={onOpenChange}
      form={form}
      testId="start-form-dialog"
      fallbackFocus={fallbackFocus}
    >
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
    />
  );
}
