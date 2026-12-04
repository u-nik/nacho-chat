import { createFileRoute } from "@tanstack/react-router";
import { SignOutButton } from "@/components/account/sign-out-button";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { CenteredPage } from "@/components/layout/centered-page";
import { ConnectionStatus } from "@/components/layout/connection-status";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/")({
  component: Home,
});

function Home() {
  const messages = useMessages();
  const account = useSignedInAccount();
  return (
    <CenteredPage title={messages.home.title} testId="home">
      <p data-testid="account-email" data-email={account.email}>
        {messages.home.signedInAs(account.email)}
      </p>
      <p className="text-muted">{messages.home.nothingYet}</p>
      <ConnectionStatus />
      <SignOutButton />
    </CenteredPage>
  );
}
