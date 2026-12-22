import { useId } from "react";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";
import type { OneTimeCodeSetup } from "@/types";
import { CurrentPasswordField } from "./current-password-field";
import { QrCode } from "./qr-code";
import { RecoveryCodes } from "./recovery-codes";
import { useOneTimeCodesForm } from "./use-one-time-codes-form";

interface OneTimeCodesFormProps {
  setup: OneTimeCodeSetup;
  hasPassword: boolean;
  // Asks for a new secret once this one ran out.
  onRestart: () => void;
  restarting: boolean;
  onDone: () => void;
}

// The base32 secret in groups of four, as authenticator apps take it typed.
function grouped(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(" ") ?? secret;
}

// The content of the "Set up one-time codes" dialog: the secret as QR code and as text, a code of the app and the
// password; then the recovery codes.
export function OneTimeCodesForm({ setup, hasPassword, onRestart, restarting, onDone }: OneTimeCodesFormProps) {
  const messages = useMessages();
  const texts = messages.profile.security.setup;
  const form = useOneTimeCodesForm(setup.setupToken, hasPassword);
  const secretId = useId();
  if (form.recoveryCodes !== null) {
    return <RecoveryCodes codes={form.recoveryCodes} onSaved={form.markSaved} onDone={onDone} />;
  }
  if (form.expired) {
    return (
      <Notice
        tone="warning"
        role="alert"
        testId="one-time-codes-expired"
        actions={
          <Button variant="secondary" disabled={restarting} onClick={onRestart} data-testid="one-time-codes-restart">
            {texts.restart}
          </Button>
        }
      >
        {texts.expired}
      </Notice>
    );
  }
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="one-time-codes-form">
      <p>{texts.scan}</p>
      <div className="flex flex-col items-center gap-4">
        <QrCode text={setup.uri} label={texts.qr} />
        <div className="flex w-full flex-col gap-2">
          <Label htmlFor={secretId}>{texts.secret}</Label>
          <Input
            id={secretId}
            readOnly
            value={grouped(setup.secret)}
            onFocus={(event) => event.target.select()}
            className="font-mono text-code"
            data-testid="one-time-codes-secret"
          />
        </div>
      </div>
      <FormField
        label={texts.code}
        error={
          form.codeError === null
            ? null
            : form.codeError === "wrong"
              ? texts.wrongCode
              : messages.fieldErrors[form.codeError]
        }
        errorCode={form.codeError}
        testId="one-time-codes-code"
      >
        {(control) => (
          <Input
            {...control}
            name="code"
            autoComplete="one-time-code"
            inputMode="numeric"
            spellCheck={false}
            maxLength={64}
            value={form.code}
            onChange={(event) => form.setCode(event.target.value)}
            disabled={form.busy}
            data-testid="one-time-codes-code"
          />
        )}
      </FormField>
      {hasPassword && (
        <CurrentPasswordField
          value={form.password}
          onChange={form.setPassword}
          error={form.passwordError}
          disabled={form.busy}
          testId="one-time-codes-password"
        />
      )}
      {form.error !== null && <ErrorNote error={form.error} testId="one-time-codes-error" />}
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
          data-testid="one-time-codes-submit"
        />
      </DialogFooter>
    </form>
  );
}
