import { SubmitButton } from "@/components/form/submit-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Fact } from "@/components/layout/fact";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Button, buttonVariants } from "@/components/ui/button";
import { providerLoginHref } from "@/lib/auth";
import { publicConfig } from "@/lib/public-config";
import { providerName } from "@/lib/sign-in";
import { useMessages } from "@/messages";
import { IdentitySignIn } from "./identity-sign-in";
import { type IdentityConfirmation, type IdentityLookup, useIdentityConfirmation } from "./use-identity-confirmation";
import { useIdentityLinkSecret } from "./use-identity-link-secret";

// The page of a sign-in's link (docs/specification.md 5.3). A button confirms it, not the opening: a scanner of the
// mailbox that opens links confirms nothing. Somebody else may have begun the sign-in, so the page says what will be
// linked to which account, and in any browser but the one in which it began, the account itself has to sign in first.
export function IdentityConfirmationPage() {
  const texts = useMessages().signIn.confirmIdentity;
  const secret = useIdentityLinkSecret();
  return (
    <CenteredPage title={texts.title} testId="confirm-identity">
      {secret === null ? (
        <p data-testid="confirm-identity-missing">{texts.missing}</p>
      ) : (
        // Whatever has focus and goes (the sign-in giving way to the confirmation) leaves it in the card.
        <FocusKeeper className="gap-4">
          <Confirmation secret={secret} />
        </FocusKeeper>
      )}
    </CenteredPage>
  );
}

function Confirmation({ secret }: { secret: string }) {
  const messages = useMessages();
  const texts = messages.signIn.confirmIdentity;
  const confirmation = useIdentityConfirmation(secret);
  const { link } = confirmation;
  if (confirmation.rejected) {
    return (
      <p role="status" data-testid="confirm-identity-rejected">
        {texts.rejected}
      </p>
    );
  }
  if (confirmation.linkedProvider !== null) {
    return <Linked provider={confirmation.linkedProvider} signedIn={link?.signedIn === true} />;
  }
  if (confirmation.gone !== null) {
    return (
      <ErrorNote error={confirmation.gone} overrides={{ link_invalid: texts.gone }} testId="confirm-identity-gone" />
    );
  }
  if (confirmation.lookupError !== null) {
    return <ErrorPanel error={confirmation.lookupError} onRetry={confirmation.refresh} />;
  }
  if (link === undefined) {
    return (
      <p role="status" className="text-muted" data-testid="pending">
        {messages.loading}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-6" data-testid="confirm-identity-link" data-next={link.next}>
      <About link={link} />
      {link.next === "sign_in" && (
        <IdentitySignIn
          secret={secret}
          link={link}
          onSignedIn={confirmation.signedIn}
          refreshing={confirmation.refreshing}
        />
      )}
      {confirmation.error !== null && <ErrorNote error={confirmation.error} testId="confirm-identity-error" />}
      <Answers link={link} confirmation={confirmation} />
    </div>
  );
}

// What the link would link to which account, and what this browser can do about it.
function About({ link }: { link: IdentityLookup }) {
  const texts = useMessages().signIn.confirmIdentity;
  const name = providerName(publicConfig.providers, link.provider);
  return (
    <div className="flex flex-col gap-4">
      <p data-testid="confirm-identity-text">
        {link.existing ? texts.existing({ name }) : texts.created({ name, email: link.email })}
      </p>
      <dl className="flex flex-col gap-3 rounded-surface border border-border p-4">
        <Fact term={texts.provider} testId="confirm-identity-provider">
          {name}
        </Fact>
        <Fact term={texts.identity} testId="confirm-identity-identity">
          {link.identity}
        </Fact>
        <Fact term={link.existing ? texts.account : texts.newAccount} testId="confirm-identity-account">
          {link.email}
        </Fact>
      </dl>
      {!link.beganHere && (
        <Notice tone="warning" title={texts.elsewhere} testId="confirm-identity-elsewhere">
          {elsewhere(link, texts)}
        </Notice>
      )}
      {link.signedInAs !== undefined && (
        <p className="text-muted" data-testid="confirm-identity-signed-in-as">
          {texts.signedInAs({ email: link.signedInAs })}
        </p>
      )}
    </div>
  );
}

type Texts = ReturnType<typeof useMessages>["signIn"]["confirmIdentity"];

// What follows from a sign-in that began in another browser.
function elsewhere(link: IdentityLookup, texts: Texts): string {
  if (link.next === "confirm") {
    return texts.signedInHere;
  }
  if (link.next === "other_browser") {
    return texts.otherBrowser;
  }
  const mayEnter = link.signIn.password || link.signIn.providers.length > 0;
  return mayEnter ? texts.signInFirst({ email: link.email }) : texts.noWayIn;
}

interface AnswersProps {
  link: IdentityLookup;
  confirmation: IdentityConfirmation;
}

function Answers({ link, confirmation }: AnswersProps) {
  const texts = useMessages().signIn.confirmIdentity;
  const reject = (
    <Button
      variant="outline"
      onClick={confirmation.reject}
      disabled={confirmation.rejecting || confirmation.confirming}
      aria-busy={confirmation.rejecting}
      data-testid="confirm-identity-reject"
    >
      {confirmation.rejecting ? texts.rejecting : texts.reject}
    </Button>
  );
  if (link.next !== "confirm") {
    return <div>{reject}</div>;
  }
  return (
    <form
      className="flex flex-wrap gap-3"
      onSubmit={confirmation.submit}
      noValidate
      data-testid="confirm-identity-form"
    >
      <SubmitButton
        busy={confirmation.confirming}
        disabled={confirmation.rejecting}
        label={texts.submit}
        busyLabel={texts.submitting}
        data-testid="confirm-identity-submit"
      />
      {reject}
    </form>
  );
}

// An account that existed: it signs in through the provider next, unless this browser is signed in to it already.
function Linked({ provider, signedIn }: { provider: string; signedIn: boolean }) {
  const texts = useMessages().signIn.confirmIdentity;
  const name = providerName(publicConfig.providers, provider);
  return (
    <div className="flex flex-col gap-4">
      <p role="status" data-testid="confirm-identity-linked">
        {signedIn ? texts.linkedHere({ name }) : texts.linked({ name })}
      </p>
      <div>
        {/* A whole page load, also into the application: the document of this page carries the strict policy of the
            pages that take a link (apps/server/internal/web). */}
        <a
          href={signedIn ? "/" : providerLoginHref(provider, undefined)}
          className={buttonVariants()}
          data-testid="confirm-identity-continue"
        >
          {signedIn ? texts.open : texts.continueWith({ name })}
        </a>
      </div>
    </div>
  );
}
