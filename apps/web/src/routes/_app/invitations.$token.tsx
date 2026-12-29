import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";
import { InvitationProblem, type InvitationProblemKind } from "@/components/invitations/invitation-problem";
import { useAcceptInvitation } from "@/components/invitations/use-accept-invitation";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { ErrorView } from "@/components/layout/error-view";
import { PendingView } from "@/components/layout/pending-view";
import { SpaceIcon } from "@/components/space/space-icon";
import { Button } from "@/components/ui/button";
import { errorCode, type KnownErrorCode } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { isInvitationToken } from "@/lib/invitations";
import { invitationQueries } from "@/lib/queries/invitations";
import { useLocale, useMessages } from "@/messages";

// The link from an invitation: preview of the Space and "Join". Whoever is not signed in comes back here after sign-in.
export const Route = createFileRoute("/_app/invitations/$token")({
  loader: async ({ context, params }) => {
    if (isInvitationToken(params.token)) {
      // Expired, someone else's, unknown: the view shows these states itself, so the loader does not fail on them.
      await context.queryClient.prefetchQuery(invitationQueries.preview(params.token));
    }
  },
  component: Invitation,
});

// The codes with which the API refuses an invitation; all other errors are temporary and can be retried.
const PROBLEMS: Partial<Record<KnownErrorCode, InvitationProblemKind>> = {
  invitation_gone: "gone",
  invitation_not_for_you: "notForYou",
  member_deactivated: "deactivated",
  membership_ended: "ended",
  not_found: "notFound",
  invalid_request: "notFound",
  limit_reached: "limit",
};

function Invitation() {
  const { token } = Route.useParams();
  // A new link is a new invitation: the state and a running acceptance belong to the old one.
  return isInvitationToken(token) ? (
    <InvitationPreview key={token} token={token} />
  ) : (
    <InvitationProblem kind="notFound" />
  );
}

function InvitationPreview({ token }: { token: string }) {
  const messages = useMessages();
  const locale = useLocale();
  const preview = useQuery(invitationQueries.preview(token));
  const acceptance = useAcceptInvitation(token);
  const alreadyMember = preview.data?.alreadyMember === true;

  const enter = useEffectEvent(() => {
    if (acceptance.idle) {
      acceptance.accept();
    }
  });
  // Whoever is already a member should land in the Space right away. Only the acceptance says where; in that case it
  // does not use up the invitation.
  useEffect(() => {
    if (alreadyMember) {
      enter();
    }
  }, [alreadyMember]);

  const failure = acceptance.error ?? (preview.data === undefined ? preview.error : null);
  if (failure !== null) {
    const problem = PROBLEMS[errorCode(failure)];
    if (problem !== undefined) {
      return <InvitationProblem kind={problem} error={failure} />;
    }
    if (preview.data === undefined) {
      return <ErrorView error={failure} onRetry={() => void preview.refetch()} />;
    }
  }
  if (preview.data === undefined) {
    return <PendingView />;
  }
  const { space, expiresAt, role } = preview.data;
  return (
    <CenteredPage
      title={messages.invitation.title({ space: space.name })}
      testId="invitation"
      media={<SpaceIcon id={null} name={space.name} icon={space.icon} src={space.iconUrl} size="lg" />}
    >
      {alreadyMember ? (
        <p role="status" className="text-muted" data-testid="invitation-already-member">
          {messages.invitation.alreadyMember}
        </p>
      ) : (
        <>
          <p className="text-muted" data-testid="invitation-text" data-role={role}>
            {role === "guest" ? messages.invitation.textGuest : messages.invitation.text}
          </p>
          <p className="text-caption text-muted">
            {messages.invitation.expires({ date: formatDate(locale, expiresAt) })}
          </p>
        </>
      )}
      {acceptance.error !== null && (
        <div data-testid="invitation-accept-error">
          <ErrorPanel error={acceptance.error} onRetry={acceptance.accept} />
        </div>
      )}
      {!alreadyMember && (
        <div>
          <Button
            size="lg"
            onClick={acceptance.accept}
            disabled={acceptance.busy}
            aria-busy={acceptance.busy}
            data-testid="invitation-accept"
          >
            {acceptance.busy ? messages.invitation.joining : messages.invitation.join}
          </Button>
        </div>
      )}
    </CenteredPage>
  );
}
