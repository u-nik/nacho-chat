import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import type { Passkey } from "@/types";
import { CurrentPasswordField } from "./current-password-field";
import { usePasskeyRemoveForm } from "./use-passkey-remove-form";

interface PasskeyRemoveFormProps {
  passkey: Passkey;
  hasPassword: boolean;
}

// The content of the "Remove passkey" dialog: the password, which confirms it.
export function PasskeyRemoveForm({ passkey, hasPassword }: PasskeyRemoveFormProps) {
  const messages = useMessages();
  const texts = messages.profile.security.passkeys.remove;
  const form = usePasskeyRemoveForm(passkey, hasPassword);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="passkey-remove-form">
      {hasPassword && (
        <CurrentPasswordField
          value={form.password}
          onChange={form.setPassword}
          error={form.passwordError}
          disabled={form.busy}
          testId="passkey-remove-password"
        />
      )}
      {form.error !== null && <ErrorNote error={form.error} testId="passkey-remove-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          variant="danger"
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="passkey-remove-submit"
        />
      </DialogFooter>
    </form>
  );
}
