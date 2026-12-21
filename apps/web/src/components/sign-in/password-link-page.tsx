import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CenteredPage } from "@/components/layout/centered-page";
import { linkSecret } from "@/lib/sign-in";
import { useMessages } from "@/messages";
import { NewPasswordForm } from "./new-password-form";

interface PasswordLinkPageProps {
  reset: boolean;
}

// The page a link from an email leads to (docs/specification.md 5.3). Its secret is in the fragment, which the browser
// sends to no server: the page takes it once, removes it from the address, and only sending the form uses the link up.
// The server gives this page a policy that loads nothing from elsewhere and sends no referrer.
export function PasswordLinkPage({ reset }: PasswordLinkPageProps) {
  const texts = useMessages().signIn.newPassword;
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const [secret] = useState(() => linkSecret(hash));

  useEffect(() => {
    if (hash !== "") {
      void navigate({ to: ".", hash: "", replace: true });
    }
  }, [hash, navigate]);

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
