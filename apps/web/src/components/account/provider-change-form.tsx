import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMessages } from "@/messages";
import { CurrentPasswordField } from "./current-password-field";
import { type ProviderChange, useProviderChange } from "./use-provider-change";

interface ProviderChangeFormProps {
  change: ProviderChange;
  provider: { id: string; name: string };
  hasPassword: boolean;
}

// The content of the dialogs "Link" and "Unlink" of a provider: the password, which confirms the change.
export function ProviderChangeForm({ change, provider, hasPassword }: ProviderChangeFormProps) {
  const messages = useMessages();
  const texts = messages.profile.security.providers;
  const form = useProviderChange(change, provider, hasPassword);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid={`provider-${change}-form`}>
      {hasPassword && (
        <CurrentPasswordField
          value={form.password}
          onChange={form.setPassword}
          error={form.passwordError}
          disabled={form.busy}
          testId={`provider-${change}-password`}
        />
      )}
      {form.error !== null && <ErrorNote error={form.error} testId={`provider-${change}-error`} />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        {change === "link" ? (
          <SubmitButton
            busy={form.busy}
            label={texts.link.submit({ name: provider.name })}
            busyLabel={texts.link.submitting}
            data-testid="provider-link-submit"
          />
        ) : (
          <SubmitButton
            variant="danger"
            busy={form.busy}
            label={texts.unlink.submit}
            busyLabel={texts.unlink.submitting}
            data-testid="provider-unlink-submit"
          />
        )}
      </DialogFooter>
    </form>
  );
}
