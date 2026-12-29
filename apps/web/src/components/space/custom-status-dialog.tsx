import { useEffect } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { closeOverlay } from "@/lib/overlays";
import { useMessages } from "@/messages";
import { CustomStatusForm } from "./custom-status-form";
import { useActiveSpace } from "./use-active-space";

interface CustomStatusDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Focus target on closing: the menu that opened the dialog may have gone with its drawer.
  fallbackFocus: () => HTMLElement | null;
}

// "Set a status" in the sidebar's header: for the open Space, where the status belongs to.
export function CustomStatusDialog({ open, onOpenChange, fallbackFocus }: CustomStatusDialogProps) {
  const texts = useMessages().customStatus;
  const space = useActiveSpace();
  const spaceId = space?.id ?? null;
  // Leaving the Space (the browser's "Back", a notification) closes the dialog: what is typed there is for that Space.
  useEffect(() => {
    if (spaceId !== null) {
      return () => closeOverlay("status");
    }
  }, [spaceId]);
  return (
    <FormDialog
      open={open && space !== null}
      onOpenChange={onOpenChange}
      title={texts.title}
      description={space === null ? "" : texts.description({ space: space.name })}
      size="xl"
      testId="custom-status-dialog"
      fallbackFocus={fallbackFocus}
    >
      {space !== null && <CustomStatusForm key={space.id} space={space} />}
    </FormDialog>
  );
}
