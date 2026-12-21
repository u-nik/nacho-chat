import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PASSWORD_MIN_LENGTH } from "@/constants/sign-in";
import { useMessages } from "@/messages";
import { useNewPasswordForm } from "./use-new-password-form";

interface NewPasswordFormProps {
  secret: string;
  // A new password after a reset; otherwise the first one, of a registration or an account somebody else created.
  reset: boolean;
}

// The new password, with the field password managers fill with a generated one.
export function NewPasswordForm({ secret, reset }: NewPasswordFormProps) {
  const messages = useMessages();
  const texts = messages.signIn;
  const form = useNewPasswordForm(secret);
  if (form.linkGone) {
    return <LinkGone reset={reset} error={form.error} />;
  }
  const passwordError =
    form.passwordError === null
      ? null
      : form.passwordError === "too_short"
        ? texts.passwordErrors.too_short(PASSWORD_MIN_LENGTH)
        : form.passwordError === "too_long" || form.passwordError === "not_allowed"
          ? texts.passwordErrors[form.passwordError]
          : messages.fieldErrors[form.passwordError];
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="new-password-form">
      {reset && <p className="text-muted">{texts.newPassword.resetNote}</p>}
      <FormField
        label={texts.newPassword.label}
        hint={texts.passwordRules(PASSWORD_MIN_LENGTH)}
        error={passwordError}
        errorCode={form.passwordError}
        testId="new-password"
      >
        {(control) => (
          <Input
            {...control}
            type="password"
            name="password"
            autoComplete="new-password"
            value={form.password}
            onChange={(event) => form.setPassword(event.target.value)}
            data-testid="new-password"
          />
        )}
      </FormField>
      {form.error !== null && <ErrorNote error={form.error} testId="new-password-error" />}
      <div>
        <SubmitButton
          busy={form.busy}
          label={texts.newPassword.submit}
          busyLabel={texts.newPassword.submitting}
          data-testid="new-password-submit"
        />
      </div>
    </form>
  );
}

// A link that is used, expired or unknown: the way to a new one.
function LinkGone({ reset, error }: { reset: boolean; error: unknown }) {
  const texts = useMessages().signIn.newPassword;
  return (
    <div className="flex flex-col gap-4">
      <ErrorNote error={error} testId="new-password-link-gone" />
      <div>
        {reset ? (
          <Link
            to="/forgot-password"
            className={buttonVariants({ variant: "secondary" })}
            data-testid="new-password-request"
          >
            {texts.requestNew}
          </Link>
        ) : (
          <Link to="/register" className={buttonVariants({ variant: "secondary" })} data-testid="new-password-register">
            {texts.registerAgain}
          </Link>
        )}
      </div>
    </div>
  );
}
