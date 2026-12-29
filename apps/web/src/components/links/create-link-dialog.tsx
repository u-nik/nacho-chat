import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import { CreateLinkForm } from "./create-link-form";

interface CreateLinkDialogProps {
  spaceId: string;
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: the channel can be archived meanwhile.
  fallbackFocus: () => HTMLElement | null;
}

// "Add link", from the conversation's menu and from the row of links.
export function CreateLinkDialog({
  spaceId,
  conversationId,
  open,
  onOpenChange,
  fallbackFocus,
}: CreateLinkDialogProps) {
  const texts = useMessages().conversationLinks;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.add}
      description={texts.addDescription}
      size="md"
      testId="create-link-dialog"
      fallbackFocus={fallbackFocus}
    >
      <CreateLinkForm spaceId={spaceId} conversationId={conversationId} />
    </FormDialog>
  );
}
