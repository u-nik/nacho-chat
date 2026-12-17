import type { ReactNode } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Form } from "@/types";

interface WorkflowFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // The form, as far as it is there: the form of a message loads when the dialog opens.
  form: Form | null;
  testId: string;
  // Where focus goes on closing if the element that opened the dialog has disappeared.
  fallbackFocus?: () => HTMLElement | null;
  children: ReactNode;
}

// The dialog a form of a workflow is filled in (specification 3.25): its title above it, its introduction below that.
// Closing with answers in it asks first; while it sends, it stays open.
export function WorkflowFormDialog({
  open,
  onOpenChange,
  form,
  testId,
  fallbackFocus,
  children,
}: WorkflowFormDialogProps) {
  const texts = useMessages().workflows.answers;
  const intro = form?.intro.trim() ?? "";
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={form === null || form.title === "" ? texts.title : form.title}
      description={intro === "" ? texts.description : intro}
      testId={testId}
      {...(fallbackFocus === undefined ? {} : { fallbackFocus })}
    >
      {children}
    </FormDialog>
  );
}
