import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LIMITS, PASSKEY_NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { useMessages } from "@/messages";
import { CurrentPasswordField } from "./current-password-field";
import { RecoveryCodes } from "./recovery-codes";
import { usePasskeyAddForm } from "./use-passkey-add-form";

interface PasskeyAddFormProps {
  hasPassword: boolean;
  onDone: () => void;
}

// The content of the "Add a passkey" dialog: a name and the password, then the browser asks for the passkey; for the
// first second factor of the account, the recovery codes follow.
export function PasskeyAddForm({ hasPassword, onDone }: PasskeyAddFormProps) {
  const messages = useMessages();
  const texts = messages.profile.security.passkeys;
  const form = usePasskeyAddForm(hasPassword);
  if (form.recoveryCodes !== null) {
    return <RecoveryCodes codes={form.recoveryCodes} onSaved={form.markSaved} onDone={onDone} />;
  }
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="passkey-add-form">
      <FormField
        label={texts.add.name}
        hint={texts.add.nameHint}
        error={
          form.nameError === null
            ? null
            : form.nameError === "too_long"
              ? texts.add.nameTooLong({ max: LIMITS.passkeyNameLength })
              : messages.fieldErrors[form.nameError]
        }
        errorCode={form.nameError}
        testId="passkey-name-input"
      >
        {(control) => (
          <Input
            {...control}
            autoComplete="off"
            maxLength={PASSKEY_NAME_INPUT_MAX_LENGTH}
            value={form.name}
            onChange={(event) => form.setName(event.target.value)}
            disabled={form.busy}
            data-testid="passkey-name-input"
          />
        )}
      </FormField>
      {hasPassword && (
        <CurrentPasswordField
          value={form.password}
          onChange={form.setPassword}
          error={form.passwordError}
          disabled={form.busy}
          testId="passkey-add-password"
        />
      )}
      {form.problem !== null && (
        <Notice tone="warning" role="alert" testId="passkey-add-problem">
          <p data-problem={form.problem}>{texts.add.problems[form.problem]}</p>
        </Notice>
      )}
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="passkey-add-error"
          overrides={{
            limit_reached: texts.add.limit({ max: LIMITS.passkeysPerAccount }),
            not_found: texts.add.notOffered,
          }}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy && !form.asking} data-testid="passkey-add-cancel">
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={texts.add.submit}
          busyLabel={texts.add.submitting}
          data-testid="passkey-add-submit"
        />
      </DialogFooter>
    </form>
  );
}
