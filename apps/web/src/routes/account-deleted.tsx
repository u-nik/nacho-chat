import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/account-deleted")({
  component: AccountDeleted,
});

function AccountDeleted() {
  const messages = useMessages();
  return (
    <CenteredPage title={messages.accountDeleted.title} testId="account-deleted">
      <p className="text-muted">{messages.accountDeleted.text}</p>
    </CenteredPage>
  );
}
