import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { OpenChannelInvitations } from "@/components/shared-channels/open-channel-invitations";
import { SharedChannelList } from "@/components/shared-channels/shared-channel-list";
import { useSpace } from "@/components/space/use-active-space";
import { LIMITS } from "@/constants/limits";
import { can } from "@/lib/permissions";
import { sharedChannelQueries } from "@/lib/queries/shared-channels";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/shared-channels")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && can(space, "channels.share")) {
      await Promise.all([
        context.queryClient.prefetchQuery(sharedChannelQueries.list(space.id)),
        context.queryClient.prefetchQuery(sharedChannelQueries.invitations(space.id)),
      ]);
    }
  },
  component: SharedChannels,
});

// The channels the Space shares with other Spaces and the open invitations into its channels (3.27), for owners and
// admins.
function SharedChannels() {
  const messages = useMessages();
  const space = useSpace();
  const texts = messages.sharedChannels;
  return (
    <ContentPage title={texts.title} description={texts.description} testId="shared-channels" context={space.name}>
      {can(space, "channels.share") ? (
        <>
          <Section title={texts.channels.title} description={texts.channels.text}>
            <FocusKeeper testId="shared-channels-region">
              <SharedChannelList space={space} />
            </FocusKeeper>
          </Section>
          <Section
            title={texts.invitations.title}
            description={texts.invitations.text({ count: LIMITS.channelInvitationDays })}
          >
            <FocusKeeper testId="open-channel-invitations-region">
              <OpenChannelInvitations space={space} />
            </FocusKeeper>
          </Section>
        </>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.sharedChannels}
        </Notice>
      )}
    </ContentPage>
  );
}
