import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useMessages } from "@/messages";
import { useDeleteAccount } from "./use-delete-account";
import { useSignedInAccount } from "./use-signed-in-account";

// The content of the "Delete account" dialog: first the check for Spaces without another Owner, then the email address
// for confirmation.
export function DeleteAccountForm() {
  const messages = useMessages();
  const account = useSignedInAccount();
  const form = useDeleteAccount(account.email);
  const texts = messages.profile.deletion.dialog;

  if (form.check.isError) {
    return <ErrorPanel error={form.check.error} onRetry={() => void form.check.refetch()} />;
  }
  if (form.check.data === undefined) {
    return (
      <p role="status" className="text-muted" data-testid="delete-account-pending">
        {messages.loading}
      </p>
    );
  }
  const blocking = form.check.data.lastOwnerOf;
  if (blocking.length > 0) {
    return (
      <div className="flex flex-col gap-6" data-testid="delete-account-blocked">
        <p>{texts.lastOwner}</p>
        <ul className="flex flex-col gap-2">
          {blocking.map((space) => (
            <li key={space.id}>
              <Link
                to="/s/$slug/members"
                params={{ slug: space.slug }}
                className="text-label underline underline-offset-2 hover:text-muted"
                data-testid="delete-account-blocking-space"
                data-slug={space.slug}
              >
                {space.name}
              </Link>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary">{messages.common.close}</Button>
          </DialogClose>
        </DialogFooter>
      </div>
    );
  }
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6">
      <FormField label={texts.confirmLabel({ email: account.email })}>
        {(control) => (
          <Input
            {...control}
            type="email"
            value={form.confirmation}
            onChange={(event) => form.setConfirmation(event.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={form.busy}
            data-testid="delete-account-confirmation"
          />
        )}
      </FormField>
      {form.error !== null && <ErrorNote error={form.error} testId="delete-account-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          variant="danger"
          busy={form.busy}
          disabled={!form.confirmed}
          label={texts.confirm}
          busyLabel={texts.deleting}
          data-testid="delete-account-submit"
        />
      </DialogFooter>
    </form>
  );
}
