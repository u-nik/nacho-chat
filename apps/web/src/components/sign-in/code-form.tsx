import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/messages";
import { useCodeForm } from "./use-code-form";

interface CodeFormProps {
  returnTo: string | undefined;
}

// The field for the one-time code, which the browser and password managers fill from an authenticator.
export function CodeForm({ returnTo }: CodeFormProps) {
  const messages = useMessages();
  const texts = messages.signIn.code;
  const form = useCodeForm(returnTo);
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="sign-in-code-form">
      <p className="text-muted" data-testid="sign-in-code-help">
        {texts.help}
      </p>
      <FormField
        label={texts.label}
        error={form.codeError === null ? null : messages.fieldErrors[form.codeError]}
        errorCode={form.codeError}
        testId="sign-in-code"
      >
        {(control) => (
          <Input
            {...control}
            name="code"
            autoComplete="one-time-code"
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
          className="rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="sign-in-code-back"
        >
          {texts.back}
        </Link>
      </div>
    </form>
  );
}
