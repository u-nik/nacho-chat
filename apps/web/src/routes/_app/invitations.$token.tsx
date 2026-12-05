import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";
import { InvitationProblem, type InvitationProblemKind } from "@/components/invitations/invitation-problem";
import { useAcceptInvitation } from "@/components/invitations/use-accept-invitation";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { PendingView } from "@/components/layout/pending-view";
import { SpaceIcon } from "@/components/space/space-icon";
import { Button } from "@/components/ui/button";
import { errorCode, type KnownErrorCode } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { isInvitationToken } from "@/lib/invitations";
import { invitationQueries } from "@/lib/queries/invitations";
import { useLocale, useMessages } from "@/messages";

// Der Link aus einer Einladung: Vorschau des Space und „Beitreten“. Wer nicht angemeldet ist, kommt nach der Anmeldung hierher zurück.
export const Route = createFileRoute("/_app/invitations/$token")({
  loader: async ({ context, params }) => {
    if (isInvitationToken(params.token)) {
      // Abgelaufen, fremd, unbekannt: Diese Zustände zeigt die Ansicht selbst, deshalb scheitert der Loader nicht daran.
      await context.queryClient.prefetchQuery(invitationQueries.preview(params.token));
    }
  },
  component: Invitation,
});

// Die Codes, mit denen die API eine Einladung ablehnt; alle anderen Fehler sind vorübergehend und lassen sich wiederholen.
const PROBLEMS: Partial<Record<KnownErrorCode, InvitationProblemKind>> = {
  invitation_gone: "gone",
  invitation_not_for_you: "notForYou",
  member_deactivated: "deactivated",
  not_found: "notFound",
  invalid_request: "notFound",
  limit_reached: "limit",
};

function Invitation() {
  const { token } = Route.useParams();
  // Ein neuer Link ist eine neue Einladung: Zustand und laufende Annahme gehören zum alten.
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
  // Wer schon Mitglied ist, soll gleich im Space landen. Wohin, sagt nur die Annahme; sie verbraucht die Einladung dann nicht.
  useEffect(() => {
    if (alreadyMember) {
      enter();
    }
  }, [alreadyMember]);

  const failure = acceptance.error ?? (preview.data === undefined ? preview.error : null);
  if (failure !== null) {
    const problem = PROBLEMS[errorCode(failure)];
    if (problem !== undefined) {
      return <InvitationProblem kind={problem} />;
    }
    if (preview.data === undefined) {
      return (
        <main className="flex min-w-0 flex-1">
          <ErrorPanel error={failure} onRetry={() => void preview.refetch()} />
        </main>
      );
    }
  }
  if (preview.data === undefined) {
    return <PendingView />;
  }
  const { space, expiresAt } = preview.data;
  return (
    <CenteredPage
      title={messages.invitation.title(space.name)}
      testId="invitation"
      media={<SpaceIcon name={space.name} icon={space.icon} size="lg" />}
    >
      {alreadyMember ? (
        <p role="status" className="text-muted" data-testid="invitation-already-member">
          {messages.invitation.alreadyMember}
        </p>
      ) : (
        <>
          <p className="text-muted">{messages.invitation.text}</p>
          <p className="text-caption text-muted">{messages.invitation.expires(formatDate(locale, expiresAt))}</p>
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
