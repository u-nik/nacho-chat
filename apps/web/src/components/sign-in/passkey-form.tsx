import { Link } from "@tanstack/react-router";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import type { StepFactors } from "@/lib/sign-in";
import { useMessages } from "@/messages";
import { usePasskeyForm } from "./use-passkey-form";

interface PasskeyFormProps {
  factors: StepFactors;
  returnTo: string | undefined;
}

// The second step of a sign-in with a passkey: the browser asks for it once the person presses the button, and a code
// takes its place. On a narrow phone the link to the code lies right above the one back: the last one grows its area for
// a finger only downward.
export function PasskeyForm({ factors, returnTo }: PasskeyFormProps) {
  const texts = useMessages().signIn.passkey;
  const form = usePasskeyForm(returnTo);
  return (
    <form className="flex flex-col gap-4" onSubmit={form.submit} noValidate data-testid="sign-in-passkey-form">
      <p className="text-muted">{texts.help}</p>
      {form.problem !== null && (
        <Notice tone="warning" role="alert" testId="sign-in-passkey-problem">
          <p data-problem={form.problem}>{texts.problems[form.problem]}</p>
        </Notice>
      )}
      {form.error !== null && (
        // The password was right: a refusal here is about the passkey.
        <ErrorNote
          error={form.error}
          testId="sign-in-passkey-error"
          overrides={{ invalid_credentials: texts.wrong, not_found: texts.gone }}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubmitButton
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="sign-in-passkey-submit"
        />
        <Link
          to="/sign-in/code"
          search={{ returnTo, factors }}
          className="touch-target rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="sign-in-passkey-other"
        >
          {factors === "both" ? texts.useCode : texts.useRecoveryCode}
        </Link>
      </div>
      <Link
        to="/sign-in"
        search={{ returnTo }}
        className="touch-target-down self-start rounded-control underline underline-offset-2 hover:text-muted"
        data-testid="sign-in-passkey-back"
      >
        {texts.back}
      </Link>
    </form>
  );
}
