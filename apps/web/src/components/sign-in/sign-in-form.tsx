import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { publicConfig } from "@/lib/public-config";
import { useMessages } from "@/messages";
import { useSignInForm } from "./use-sign-in-form";

interface SignInFormProps {
  email: string;
  returnTo: string | undefined;
}

// Address and password, with the fields password managers know (docs/specification.md 5.3).
export function SignInForm({ email, returnTo }: SignInFormProps) {
  const messages = useMessages();
  const texts = messages.signIn;
  const form = useSignInForm(email, returnTo);
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="sign-in-form">
      <FormField
        label={texts.email}
        error={form.emailError === null ? null : messages.fieldErrors[form.emailError]}
        errorCode={form.emailError}
        testId="sign-in-email"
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
            data-testid="sign-in-email"
          />
        )}
      </FormField>
      <FormField
        label={texts.password}
        error={form.passwordError === null ? null : messages.fieldErrors[form.passwordError]}
        errorCode={form.passwordError}
        testId="sign-in-password"
      >
        {(control) => (
          <Input
            {...control}
            type="password"
            name="password"
            autoComplete="current-password"
            value={form.password}
            onChange={(event) => form.setPassword(event.target.value)}
            data-testid="sign-in-password"
          />
        )}
      </FormField>
      {form.error !== null && (
        <ErrorNote error={form.error} testId="sign-in-error" overrides={{ invalid_credentials: texts.refused }} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubmitButton busy={form.busy} label={texts.submit} busyLabel={texts.submitting} data-testid="sign-in-submit" />
        <Link
          to="/forgot-password"
          search={form.email === "" ? {} : { email: form.email }}
          className="rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="sign-in-forgot"
        >
          {texts.forgot}
        </Link>
      </div>
      {publicConfig.registration && (
        <p className="text-muted">
          {texts.noAccount}{" "}
          <Link
            to="/register"
            search={{ returnTo }}
            className="rounded-control underline underline-offset-2 hover:text-muted"
            data-testid="sign-in-register"
          >
            {texts.register}
          </Link>
        </p>
      )}
    </form>
  );
}
