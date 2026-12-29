import { FormDialog } from "@/components/form/form-dialog";
import { DIRECT_OTHERS_MAX } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { NewDirectForm } from "./new-direct-form";

interface NewDirectDialogProps {
  space: Space;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function NewDirectDialog({ space, open, onOpenChange }: NewDirectDialogProps) {
  const texts = useMessages().direct;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={texts.description({ max: DIRECT_OTHERS_MAX })}
      size="xl"
      testId="new-direct-dialog"
    >
      <NewDirectForm space={space} />
    </FormDialog>
  );
}
