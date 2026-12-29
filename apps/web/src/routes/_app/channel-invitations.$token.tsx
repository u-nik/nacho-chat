import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorView } from "@/components/layout/error-view";
import { Notice } from "@/components/layout/notice";
import { PendingView } from "@/components/layout/pending-view";
import { AcceptChannelInvitationForm } from "@/components/shared-channels/accept-channel-invitation-form";
import { ChannelInvitationProblem } from "@/components/shared-channels/channel-invitation-problem";
import { useAcceptChannelInvitationForm } from "@/components/shared-channels/use-accept-channel-invitation-form";
import { SpaceIcon } from "@/components/space/space-icon";
import { hasErrorCode } from "@/lib/api/errors";
import { formatDate } from "@/lib/format";
import { isInvitationToken } from "@/lib/invitations";
import { sharedChannelQueries } from "@/lib/queries/shared-channels";
import { spaceQueries } from "@/lib/queries/spaces";
import { acceptingSpaces } from "@/lib/shared-channels";
import { useLocale, useMessages } from "@/messages";
import type { ChannelInvitationPreview, Space } from "@/types";

// The link of an invitation of another Space into one of its channels (3.27): where it leads, and accepting it for one of
// the person's own Spaces. Whoever is not signed in comes back here after sign-in.
export const Route = createFileRoute("/_app/channel-invitations/$token")({
  loader: async ({ context, params }) => {
    if (isInvitationToken(params.token)) {
      // Gone or unknown: the view shows that itself, so the loader does not fail on it.
      await context.queryClient.prefetchQuery(sharedChannelQueries.preview(params.token));
    }
  },
  component: ChannelInvitation,
});

function ChannelInvitation() {
  const { token } = Route.useParams();
  // A new link is a new invitation: the form and a running acceptance belong to the old one.
  return isInvitationToken(token) ? (
    <ChannelInvitationView key={token} token={token} />
  ) : (
    <ChannelInvitationProblem kind="notFound" />
  );
}

function ChannelInvitationView({ token }: { token: string }) {
  const preview = useQuery(sharedChannelQueries.preview(token));
  const spaces = useQuery(spaceQueries.list());
  if (preview.data === undefined) {
    if (preview.isError) {
      return hasErrorCode(preview.error, "invitation_gone") ? (
        <ChannelInvitationProblem kind="gone" error={preview.error} />
      ) : (
        <ErrorView error={preview.error} onRetry={() => void preview.refetch()} />
      );
    }
    return <PendingView />;
  }
  if (spaces.data === undefined) {
    return spaces.isError ? <ErrorView error={spaces.error} onRetry={() => void spaces.refetch()} /> : <PendingView />;
  }
  return <ChannelInvitationCard token={token} preview={preview.data} spaces={spaces.data.items} />;
}

interface ChannelInvitationCardProps {
  token: string;
  preview: ChannelInvitationPreview;
  spaces: readonly Space[];
}

function ChannelInvitationCard({ token, preview, spaces }: ChannelInvitationCardProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.channelInvitation;
  const eligible = acceptingSpaces(spaces, locale);
  const form = useAcceptChannelInvitationForm(token, preview.channelName, eligible);
  if (form.gone) {
    return <ChannelInvitationProblem kind="gone" />;
  }
  return (
    <CenteredPage
      title={texts.title({ space: preview.spaceName })}
      testId="channel-invitation"
      media={<SpaceIcon id={null} name={preview.spaceName} icon={preview.spaceIcon} src={null} size="lg" />}
    >
      <p
        className="text-muted"
        data-testid="channel-invitation-text"
        data-space={preview.spaceName}
        data-channel={preview.channelName}
      >
        {texts.text({ channel: preview.channelName })}
      </p>
      <p
        className="text-caption text-muted"
        data-testid="channel-invitation-expires"
        data-expires-at={preview.expiresAt}
      >
        {texts.expires({ date: formatDate(locale, preview.expiresAt) })}
      </p>
      {eligible.length === 0 ? (
        <Notice tone="warning" testId="channel-invitation-no-space">
          {texts.noSpace}
        </Notice>
      ) : (
        <AcceptChannelInvitationForm spaces={eligible} form={form} />
      )}
    </CenteredPage>
  );
}
