import { SubmitButton } from "@/components/form/submit-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
import { buttonVariants } from "@/components/ui/button";
import { providerLoginHref } from "@/lib/auth";
import { publicConfig } from "@/lib/public-config";
import { providerName } from "@/lib/sign-in";
import { useMessages } from "@/messages";
import { useIdentityConfirmation } from "./use-identity-confirmation";
import { useLinkSecret } from "./use-link-secret";

// The page of a sign-in's link (spec 5.3): a button confirms, so that a mail scanner that opens links confirms nothing.
export function IdentityConfirmationPage() {
  const texts = useMessages().signIn.confirmIdentity;
  const secret = useLinkSecret();
  return (
    <CenteredPage title={texts.title} testId="confirm-identity">
      {secret === null ? (
        <p data-testid="confirm-identity-missing">{texts.missing}</p>
      ) : (
        <Confirmation secret={secret} />
      )}
    </CenteredPage>
  );
}

function Confirmation({ secret }: { secret: string }) {
  const texts = useMessages().signIn.confirmIdentity;
  const confirmation = useIdentityConfirmation(secret);
  if (confirmation.linkedProvider !== null) {
    const name = providerName(publicConfig.providers, confirmation.linkedProvider);
    return (
      <div className="flex flex-col gap-4">
        <p role="status" data-testid="confirm-identity-linked">
          {texts.linked(name)}
        </p>
        <div>
          <a
            href={providerLoginHref(confirmation.linkedProvider, undefined)}
            className={buttonVariants()}
            data-testid="confirm-identity-continue"
          >
            {texts.continueWith(name)}
          </a>
        </div>
      </div>
    );
  }
  if (confirmation.linkGone) {
    return (
      <ErrorNote error={confirmation.error} overrides={{ link_invalid: texts.gone }} testId="confirm-identity-gone" />
    );
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={confirmation.submit} noValidate data-testid="confirm-identity-form">
      <p className="text-muted">{texts.text}</p>
      {confirmation.error !== null && <ErrorNote error={confirmation.error} testId="confirm-identity-error" />}
      <div>
        <SubmitButton
          busy={confirmation.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="confirm-identity-submit"
        />
      </div>
    </form>
  );
}
