import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import { CurrentPasswordField } from "./current-password-field";
import { RecoveryCodes } from "./recovery-codes";
import { type SecondFactorChange, useSecondFactorChange } from "./use-second-factor-change";

interface SecondFactorChangeFormProps {
  change: SecondFactorChange;
  hasPassword: boolean;
  onDone: () => void;
}

// The content of the dialogs "Turn off one-time codes" and "New recovery codes": the password, then for new recovery
// codes the codes.
export function SecondFactorChangeForm({ change, hasPassword, onDone }: SecondFactorChangeFormProps) {
  const messages = useMessages();
  const texts = messages.profile.security;
  const form = useSecondFactorChange(change, hasPassword);
  if (form.recoveryCodes !== null) {
    return <RecoveryCodes codes={form.recoveryCodes} onSaved={form.markSaved} onDone={onDone} />;
  }
  return (
    <form
      onSubmit={form.submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid={`second-factor-${change}-form`}
    >
      {hasPassword && (
        <CurrentPasswordField
          value={form.password}
          onChange={form.setPassword}
          error={form.passwordError}
          disabled={form.busy}
          testId={`second-factor-${change}-password`}
        />
      )}
      {form.error !== null && <ErrorNote error={form.error} testId={`second-factor-${change}-error`} />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        {change === "off" ? (
          <SubmitButton
            variant="danger"
            busy={form.busy}
            label={texts.off.submit}
            busyLabel={texts.off.submitting}
            data-testid="second-factor-off-submit"
          />
        ) : (
          <SubmitButton
            busy={form.busy}
            label={texts.recovery.renewSubmit}
            busyLabel={texts.recovery.renewing}
            data-testid="second-factor-renew-submit"
          />
        )}
      </DialogFooter>
    </form>
  );
}
