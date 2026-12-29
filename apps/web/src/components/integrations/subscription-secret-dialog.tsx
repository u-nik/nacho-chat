import { useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { useMessages } from "@/messages";
import { CreatedSubscriptionSecret } from "./created-subscription-secret";

interface SubscriptionSecretDialogProps {
  // The new secret of a subscription; null while there is none to show.
  secret: string | null;
  onClose: () => void;
  fallbackFocus: () => HTMLElement | null;
}

// The new secret of a subscription, once; closing asks first until it is copied or put aside.
export function SubscriptionSecretDialog({ secret, onClose, fallbackFocus }: SubscriptionSecretDialogProps) {
  const texts = useMessages().integrations.subscriptions.reissue;
  return (
    <FormDialog
      open={secret !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={texts.dialogTitle}
      description={texts.dialogDescription}
      size="md"
      testId="subscription-secret-dialog"
      fallbackFocus={fallbackFocus}
    >
      {secret !== null && <ShownSecret secret={secret} />}
    </FormDialog>
  );
}

function ShownSecret({ secret }: { secret: string }) {
  const close = useCloseFormDialog();
  const [confirmed, setConfirmed] = useState(false);
  useFormDialogGuard({ dirty: !confirmed, busy: false });
  return (
    <CreatedSubscriptionSecret
      secret={secret}
      reissued
      onCopied={() => setConfirmed(true)}
      onDone={() => {
        setConfirmed(true);
        close();
      }}
    />
  );
}
