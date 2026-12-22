import { SubmitButton } from "@/components/form/submit-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { useEmailConfirmation } from "./use-email-confirmation";
import { useLinkSecret } from "./use-link-secret";

// The page the link to a new address leads to (docs/specification.md 5.3). A button confirms it, not the opening: a
// scanner of the mailbox that opens links confirms nothing.
export function EmailConfirmationPage() {
  const texts = useMessages().signIn.confirmEmail;
  const secret = useLinkSecret();
  return (
    <CenteredPage title={texts.title} testId="confirm-email">
      {secret === null ? <p data-testid="confirm-email-missing">{texts.missing}</p> : <Confirmation secret={secret} />}
    </CenteredPage>
  );
}

function Confirmation({ secret }: { secret: string }) {
  const texts = useMessages().signIn.confirmEmail;
  const confirmation = useEmailConfirmation(secret);
  if (confirmation.done) {
    return (
      <div className="flex flex-col gap-4">
        <p role="status" data-testid="confirm-email-done">
          {texts.done}
        </p>
        <div>
          {/* A whole page load: the document of this page carries the strict policy of the pages that take a link
              (apps/server/internal/web), which leaves out the object store of images and uploads. */}
          <a href="/" className={buttonVariants({ variant: "secondary" })} data-testid="confirm-email-open">
            {texts.open}
          </a>
        </div>
      </div>
    );
  }
  if (confirmation.linkGone) {
    return (
      <ErrorNote error={confirmation.error} overrides={{ link_invalid: texts.gone }} testId="confirm-email-gone" />
    );
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={confirmation.submit} noValidate data-testid="confirm-email-form">
      <p className="text-muted">{texts.text}</p>
      {confirmation.error !== null && <ErrorNote error={confirmation.error} testId="confirm-email-error" />}
      <div>
        <SubmitButton
          busy={confirmation.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="confirm-email-submit"
        />
      </div>
    </form>
  );
}
