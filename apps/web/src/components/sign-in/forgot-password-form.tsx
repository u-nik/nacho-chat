import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/messages";
import { CheckEmail } from "./check-email";
import { useForgotPasswordForm } from "./use-forgot-password-form";

interface ForgotPasswordFormProps {
  email: string;
}

// The address of the account that gets a link to a new password.
export function ForgotPasswordForm({ email }: ForgotPasswordFormProps) {
  const messages = useMessages();
  const texts = messages.signIn;
  const form = useForgotPasswordForm(email);
  if (form.sent !== null) {
    return (
      <CheckEmail
        text={texts.checkEmail.reset({ email: form.sent })}
        again={form.again}
        busy={form.busy}
        sentAgain={form.sentAgain}
        ready={true}
        error={form.error}
        other={form.other}
      />
    );
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="forgot-password-form">
      <p className="text-muted">{texts.forgotPage.help}</p>
      <FormField
        label={texts.email}
        error={form.emailError === null ? null : messages.fieldErrors[form.emailError]}
        errorCode={form.emailError}
        testId="forgot-password-email"
      >
        {(control) => (
          <Input
            {...control}
            type="email"
            name="email"
            autoComplete="username"
            value={form.email}
            onChange={(event) => form.setEmail(event.target.value)}
            maxLength={510}
            data-testid="forgot-password-email"
          />
        )}
      </FormField>
      {form.error !== null && <ErrorNote error={form.error} testId="forgot-password-error" />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubmitButton
          busy={form.busy}
          label={texts.forgotPage.submit}
          busyLabel={texts.forgotPage.submitting}
          data-testid="forgot-password-submit"
        />
        <Link
          to="/sign-in"
          search={form.email === "" ? {} : { email: form.email }}
          className="rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="forgot-password-back"
        >
          {texts.forgotPage.back}
        </Link>
      </div>
    </form>
  );
}
