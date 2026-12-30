import { FormDialog } from "@/components/form/form-dialog";
import { SPACE_RESTORE_DAYS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { DeleteSpaceForm } from "./delete-space-form";

interface DeleteSpaceDialogProps {
  space: Space;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Asks an owner for the address of the Space before it is deleted.
export function DeleteSpaceDialog({ space, open, onOpenChange }: DeleteSpaceDialogProps) {
  const texts = useMessages().settings.danger.dialog;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title({ name: space.name })}
      description={texts.text({ count: SPACE_RESTORE_DAYS })}
      size="md"
      testId="delete-space-dialog"
    >
      <DeleteSpaceForm space={space} />
    </FormDialog>
  );
}
