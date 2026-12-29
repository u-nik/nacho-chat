import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fieldErrorCode } from "@/lib/api/errors";
import { publicConfig } from "@/lib/public-config";
import { useMessages } from "@/messages";
import { Captcha } from "./captcha";
import { CheckEmail } from "./check-email";
import { useRegistrationForm } from "./use-registration-form";

interface RegistrationFormProps {
  email: string;
  returnTo: string | undefined;
}

// The registration: the address and the captcha; the password follows the link to the address
// (docs/specification.md 5.3).
export function RegistrationForm({ email, returnTo }: RegistrationFormProps) {
  const messages = useMessages();
  const texts = messages.signIn;
  const form = useRegistrationForm(email, returnTo);
  if (form.closed) {
    return (
      <div className="flex flex-col gap-4">
        <p data-testid="register-closed">{texts.registration.closed}</p>
        <SignInLink returnTo={returnTo} />
      </div>
    );
  }
  const captcha = publicConfig.captcha && <Captcha onPayload={form.setCaptcha} round={form.captchaRound} />;
  if (form.sent !== null) {
    return (
      <>
        <CheckEmail
          text={texts.checkEmail.registered({ email: form.sent })}
          again={form.again}
          busy={form.busy}
          sentAgain={form.sentAgain}
          ready={form.ready}
          error={form.error}
          other={form.other}
        />
        {captcha}
      </>
    );
  }
  const notAllowed = fieldErrorCode(form.error, "email") === "not_allowed";
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="register-form">
      <p className="text-muted">{texts.registration.help}</p>
      <FormField
        label={texts.email}
        error={
          form.emailError === null
            ? null
            : notAllowed
              ? texts.registration.notAllowed
              : messages.fieldErrors[form.emailError]
        }
        errorCode={form.emailError}
        testId="register-email"
      >
        {(control) => (
          <Input
            {...control}
            type="email"
            name="email"
            autoComplete="email"
            value={form.email}
            onChange={(event) => form.setEmail(event.target.value)}
            maxLength={510}
            data-testid="register-email"
          />
        )}
      </FormField>
      {captcha}
      {form.error !== null && !notAllowed && <ErrorNote error={form.error} testId="register-error" />}
      <div>
        <SubmitButton
          busy={form.busy}
          disabled={!form.ready}
          label={texts.registration.submit}
          busyLabel={texts.registration.submitting}
          data-testid="register-submit"
        />
      </div>
      <p className="text-muted">
        {texts.registration.haveAccount} <SignInLink returnTo={returnTo} inline />
      </p>
    </form>
  );
}

function SignInLink({ returnTo, inline = false }: { returnTo: string | undefined; inline?: boolean }) {
  const texts = useMessages().signIn.registration;
  return (
    <Link
      to="/sign-in"
      search={{ returnTo }}
      className={
        inline
          ? "rounded-control underline underline-offset-2 hover:text-muted"
          : buttonVariants({ variant: "secondary" })
      }
      data-testid="register-sign-in"
    >
      {texts.signIn}
    </Link>
  );
}
