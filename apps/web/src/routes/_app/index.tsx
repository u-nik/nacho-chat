import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { AccountInvitationList } from "@/components/account/account-invitation-list";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Area } from "@/components/layout/area";
import { CenteredPage } from "@/components/layout/centered-page";
import { CreateSpaceDialog } from "@/components/space/create-space-dialog";
import { Button } from "@/components/ui/button";
import { canCreateSpaces } from "@/lib/permissions";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import { startSpace } from "@/lib/spaces";
import { readAccountValue } from "@/lib/storage";
import { useMessages } from "@/messages";

// The start page leads into the last opened Space, otherwise into the first; without a Space it offers creating one, where
// the account may, and invitations.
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
  const invitations = useRef<HTMLElement>(null);
  // The list can change while the page is open, for example through joining in another tab.
  const target = startSpace(spaces.items, readAccountValue(account.id, "last-space"));
  if (target !== null) {
    return <Navigate to="/s/$slug" params={{ slug: target.slug }} replace />;
  }
  const mayCreate = canCreateSpaces(account);
  return (
    <CenteredPage
      title={messages.start.title({ name: account.name })}
      windowTitle={messages.start.pageTitle}
      testId="start"
    >
      <p className="text-muted" data-testid="start-text">
        {mayCreate ? messages.start.text : messages.start.textWithoutCreating}
      </p>
      {mayCreate && (
        <div>
          <Button onClick={() => setCreating(true)} data-testid="start-create-space">
            <Plus aria-hidden="true" />
            {messages.start.create}
          </Button>
        </div>
      )}
      {/* Holds focus after the dialog for a new Space if its button is gone and no invitation is there either. */}
      <section
        ref={invitations}
        tabIndex={-1}
        aria-labelledby="start-invitations"
        className="flex flex-col gap-3 border-t border-border pt-4"
      >
        <h2 id="start-invitations" className="text-heading">
          {messages.start.invitations}
        </h2>
        <Area>
          <AccountInvitationList />
        </Area>
      </section>
      <CreateSpaceDialog open={creating} onOpenChange={setCreating} fallbackFocus={() => invitations.current} />
    </CenteredPage>
  );
}
