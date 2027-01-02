import { Trash2 } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { DeleteAccountForm } from "./delete-account-form";

// Deletes the person's own account. The confirmation prompt asks for the email address.
export function AccountDeletion() {
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const texts = messages.profile.deletion;
  return (
    <Section title={messages.settings.danger.title} testId="account-deletion">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-surface border border-danger p-4">
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
          <p className="text-label">{texts.title}</p>
          <p className="text-caption text-muted">{texts.text}</p>
        </div>
        <Button variant="danger" onClick={() => setOpen(true)} data-testid="delete-account">
          <Trash2 aria-hidden="true" />
          {texts.button}
        </Button>
      </div>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={texts.dialog.title}
        description={texts.dialog.text}
        size="md"
        testId="delete-account-dialog"
      >
        <DeleteAccountForm />
      </FormDialog>
    </Section>
  );
}
