import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PASSWORD_MIN_LENGTH } from "@/constants/sign-in";
import { useMessages } from "@/messages";
import { CurrentPasswordField } from "./current-password-field";
import { usePasswordChangeForm } from "./use-password-change-form";
import { useSignedInAccount } from "./use-signed-in-account";

interface PasswordChangeFormProps {
  hasPassword: boolean;
}

// The content of the "Change password" dialog.
export function PasswordChangeForm({ hasPassword }: PasswordChangeFormProps) {
  const messages = useMessages();
  const signIn = messages.signIn;
  const texts = messages.profile.security.changePassword;
  const account = useSignedInAccount();
  const form = usePasswordChangeForm(account.email, hasPassword);
  const nextError =
    form.nextError === null
      ? null
      : form.nextError === "too_short"
        ? signIn.passwordErrors.too_short(PASSWORD_MIN_LENGTH)
        : form.nextError === "too_long" || form.nextError === "not_allowed"
          ? signIn.passwordErrors[form.nextError]
          : messages.fieldErrors[form.nextError];
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="password-change-form">
      {/* Password managers file the new password under the address. */}
      <input type="email" name="email" autoComplete="username" value={account.email} readOnly hidden />
      {hasPassword && (
        <CurrentPasswordField
          value={form.current}
          onChange={form.setCurrent}
          error={form.currentError}
          disabled={form.busy}
          testId="password-change-current"
        />
      )}
      <FormField
        label={texts.label}
        hint={signIn.passwordRules(PASSWORD_MIN_LENGTH)}
        error={nextError}
        errorCode={form.nextError}
        testId="password-change-new"
      >
        {(control) => (
          <Input
            {...control}
            type="password"
            name="new-password"
            autoComplete="new-password"
            value={form.next}
            onChange={(event) => form.setNext(event.target.value)}
            disabled={form.busy}
            data-testid="password-change-new"
          />
        )}
      </FormField>
      {form.error !== null && <ErrorNote error={form.error} testId="password-change-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="password-change-submit"
        />
      </DialogFooter>
    </form>
  );
}
