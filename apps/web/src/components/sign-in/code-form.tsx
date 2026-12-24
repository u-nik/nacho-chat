import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { passkeysSupported } from "@/lib/passkeys";
import type { StepFactors } from "@/lib/sign-in";
import { useMessages } from "@/messages";
import { useCodeForm } from "./use-code-form";

interface CodeFormProps {
  // Without the value, the account has one-time codes only.
  factors: StepFactors | undefined;
  returnTo: string | undefined;
}

// The field for the one-time code, which the browser and password managers fill from an authenticator. An account whose
// only second factor is a passkey enters a recovery code here. The last link grows its area for a finger only downward,
// as in PasskeyForm.
export function CodeForm({ factors, returnTo }: CodeFormProps) {
  const messages = useMessages();
  const texts = messages.signIn.code;
  const recoveryOnly = factors === "passkey";
  const form = useCodeForm(returnTo);
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="sign-in-code-form">
      <p className="text-muted" data-testid="sign-in-code-help">
        {recoveryOnly ? texts.recovery.help : texts.help}
      </p>
      <FormField
        label={recoveryOnly ? texts.recovery.label : texts.label}
        error={form.codeError === null ? null : messages.fieldErrors[form.codeError]}
        errorCode={form.codeError}
        testId="sign-in-code"
      >
        {(control) => (
          <Input
            {...control}
            name="code"
            autoComplete={recoveryOnly ? "off" : "one-time-code"}
            spellCheck={false}
            value={form.code}
            onChange={(event) => form.setCode(event.target.value)}
            maxLength={64}
            data-testid="sign-in-code"
          />
        )}
      </FormField>
      {form.error !== null && (
        // The password was right: a refusal here is about the code.
        <ErrorNote error={form.error} testId="sign-in-code-error" overrides={{ invalid_credentials: texts.wrong }} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubmitButton
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="sign-in-code-submit"
        />
        <Link
          to="/sign-in"
          search={{ returnTo }}
          className="touch-target rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="sign-in-code-back"
        >
          {texts.back}
        </Link>
      </div>
      {factors !== undefined && passkeysSupported() && (
        <Link
          to="/sign-in/passkey"
          search={{ returnTo, factors }}
          className="touch-target-down self-start rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="sign-in-code-passkey"
        >
          {texts.usePasskey}
        </Link>
      )}
    </form>
  );
}
