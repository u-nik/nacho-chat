import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { AccountInvitationList } from "@/components/account/account-invitation-list";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Area } from "@/components/layout/area";
import { CenteredPage } from "@/components/layout/centered-page";
import { CreateSpaceDialog } from "@/components/space/create-space-dialog";
import { Button } from "@/components/ui/button";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import { startSpace } from "@/lib/spaces";
import { readAccountValue } from "@/lib/storage";
import { useMessages } from "@/messages";

// Die Startseite führt in den zuletzt geöffneten Space, sonst in den ersten; ohne Space bietet sie Anlegen und Einladungen an.
export const Route = createFileRoute("/_app/")({
  loader: async ({ context }) => {
    const [account, spaces] = await Promise.all([
      context.queryClient.ensureQueryData(accountQueries.current()),
      context.queryClient.ensureQueryData(spaceQueries.list()),
    ]);
    const target = startSpace(spaces.items, readAccountValue(account.id, "last-space"));
    if (target !== null) {
      throw redirect({ to: "/s/$slug", params: { slug: target.slug }, replace: true });
    }
  },
  component: Start,
});

function Start() {
  const messages = useMessages();
  const account = useSignedInAccount();
  const { data: spaces } = useSuspenseQuery(spaceQueries.list());
  const [creating, setCreating] = useState(false);
  // Die Liste kann sich ändern, während die Seite offen ist, etwa durch einen Beitritt in einem anderen Tab.
  const target = startSpace(spaces.items, readAccountValue(account.id, "last-space"));
  if (target !== null) {
    return <Navigate to="/s/$slug" params={{ slug: target.slug }} replace />;
  }
  return (
    <CenteredPage title={messages.start.title(account.name)} windowTitle={messages.start.pageTitle} testId="start">
      <p className="text-muted">{messages.start.text}</p>
      <div>
        <Button onClick={() => setCreating(true)} data-testid="start-create-space">
          <Plus aria-hidden="true" />
          {messages.start.create}
        </Button>
      </div>
      <section aria-labelledby="start-invitations" className="flex flex-col gap-3 border-t border-border pt-4">
        <h2 id="start-invitations" className="text-heading">
          {messages.start.invitations}
        </h2>
        <Area>
          <AccountInvitationList />
        </Area>
      </section>
      <CreateSpaceDialog open={creating} onOpenChange={setCreating} />
    </CenteredPage>
  );
}
