import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/messages";
import { CurrentPasswordField } from "./current-password-field";
import { useEmailChangeForm } from "./use-email-change-form";
import { useSignedInAccount } from "./use-signed-in-account";

interface EmailChangeFormProps {
  hasPassword: boolean;
}

// The content of the "Change address" dialog: the new address and the password, then where the link went.
export function EmailChangeForm({ hasPassword }: EmailChangeFormProps) {
  const messages = useMessages();
  const texts = messages.profile.security.changeEmail;
  const account = useSignedInAccount();
  const form = useEmailChangeForm(account.email, hasPassword);
  if (form.sentTo !== null) {
    return (
      <div className="flex flex-col gap-6">
        <p role="status" data-testid="email-change-sent">
          {texts.sent({ email: form.sentTo })}
        </p>
        <DialogFooter>
          <DialogClose asChild>
            <Button data-testid="email-change-done">{messages.common.close}</Button>
          </DialogClose>
        </DialogFooter>
      </div>
    );
  }
  const emailError =
    form.emailError === null
      ? null
      : form.emailError === "reserved"
        ? texts.same
        : form.emailError === "not_allowed"
          ? texts.notAllowed
          : messages.fieldErrors[form.emailError];
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="email-change-form">
      <FormField label={texts.label} error={emailError} errorCode={form.emailError} testId="email-change-address">
        {(control) => (
          <Input
            {...control}
            type="email"
            name="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={510}
            value={form.email}
            onChange={(event) => form.setEmail(event.target.value)}
            disabled={form.busy}
            data-autofocus
            data-testid="email-change-address"
          />
        )}
      </FormField>
      {hasPassword && (
        <CurrentPasswordField
          value={form.password}
          onChange={form.setPassword}
          error={form.passwordError}
          disabled={form.busy}
          testId="email-change-password"
        />
      )}
      {form.error !== null && <ErrorNote error={form.error} testId="email-change-error" />}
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
          data-testid="email-change-submit"
        />
      </DialogFooter>
    </form>
  );
}
