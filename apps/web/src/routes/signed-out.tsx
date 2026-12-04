import { createFileRoute } from "@tanstack/react-router";
import { LogIn } from "lucide-react";
import { CenteredPage } from "@/components/layout/centered-page";
import { buttonVariants } from "@/components/ui/button";
import { loginHref } from "@/lib/auth";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/signed-out")({
  component: SignedOut,
});

function SignedOut() {
  const messages = useMessages();
  return (
    <CenteredPage title={messages.signedOut.title} testId="signed-out">
      <p className="text-muted">{messages.signedOut.text}</p>
      <div>
        <a href={loginHref("/")} className={buttonVariants()} data-testid="sign-in">
          <LogIn aria-hidden="true" />
          {messages.signedOut.signIn}
        </a>
      </div>
    </CenteredPage>
  );
}
