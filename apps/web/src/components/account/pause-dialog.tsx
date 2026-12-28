import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import { PauseForm } from "./pause-form";

interface PauseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Focus target on closing: the menu that opened the dialog may have gone with its drawer.
  fallbackFocus: () => HTMLElement | null;
}

// "Until …" in the account menu: a pause that ends at a time the person picks.
export function PauseDialog({ open, onOpenChange, fallbackFocus }: PauseDialogProps) {
  const texts = useMessages().notify.quiet.dialog;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description}
      size="md"
      testId="pause-dialog"
      fallbackFocus={fallbackFocus}
    >
      <PauseForm />
    </FormDialog>
  );
}
