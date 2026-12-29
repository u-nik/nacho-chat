import { useEffect, useRef } from "react";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Account } from "@/types";
import { SignOutButton } from "./sign-out-button";
import { useNameForm } from "./use-name-form";

// Stands in front of everything else as long as the account has no name yet.
export function NameGate({ account }: { account: Account }) {
  const messages = useMessages();
  const form = useNameForm(account);
  const input = useRef<HTMLInputElement>(null);

  // The page consists of this one question; the cursor is therefore placed in the field right away.
  useEffect(() => {
    input.current?.focus();
  }, []);

  return (
    <CenteredPage title={messages.nameGate.title} testId="name-gate">
      <p className="text-muted">{messages.nameGate.text}</p>
      <form onSubmit={form.submit} noValidate className="flex flex-col gap-4">
        <FormField
          label={messages.nameGate.label}
          error={form.nameError === null ? null : messages.fieldErrors[form.nameError]}
          errorCode={form.nameError}
          testId="name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={form.name}
              onChange={(event) => form.setName(event.target.value)}
              maxLength={NAME_INPUT_MAX_LENGTH}
              ref={input}
              autoComplete="name"
              disabled={form.busy}
              data-testid="name-input"
            />
          )}
        </FormField>
        {form.error !== null && <ErrorNote error={form.error} testId="name-error" />}
        <div>
          <SubmitButton
            busy={form.busy}
            label={messages.nameGate.submit}
            busyLabel={messages.common.saving}
            data-testid="name-submit"
          />
        </div>
      </form>
      <div className="flex flex-col gap-3 border-t border-border pt-4">
        <p className="text-caption text-muted" data-testid="account-email" data-email={account.email}>
          {messages.nameGate.signedInAs({ email: account.email })}
        </p>
        <SignOutButton />
      </div>
    </CenteredPage>
  );
}
