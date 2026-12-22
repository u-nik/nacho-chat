import { CenteredPage } from "@/components/layout/centered-page";
import { useMessages } from "@/messages";
import { NewPasswordForm } from "./new-password-form";
import { useLinkSecret } from "./use-link-secret";

interface PasswordLinkPageProps {
  reset: boolean;
}

// The page a link from an email leads to (docs/specification.md 5.3); only sending the form uses the link up. The
// server gives this page a policy that loads nothing from elsewhere and sends no referrer.
export function PasswordLinkPage({ reset }: PasswordLinkPageProps) {
  const texts = useMessages().signIn.newPassword;
  const secret = useLinkSecret();
  return (
    <CenteredPage
      title={reset ? texts.resetTitle : texts.createTitle}
      testId={reset ? "reset-password" : "create-password"}
    >
      {secret === null ? (
        <p data-testid="password-link-missing">{texts.missing}</p>
      ) : (
        <NewPasswordForm secret={secret} reset={reset} />
      )}
    </CenteredPage>
  );
}
