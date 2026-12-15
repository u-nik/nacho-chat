import { createFileRoute } from "@tanstack/react-router";
import { ChannelBrowser } from "@/components/channel/channel-browser";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { useSpace } from "@/components/space/use-active-space";
import { seesWholeSpace } from "@/lib/permissions";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// The search is in the URL: it survives a reload and can be shared. Whatever is not text there counts as no search.
const searchSchema = z.object({
  query: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/channels")({
  validateSearch: searchSchema,
  component: Channels,
});

function Channels() {
  const messages = useMessages();
  const texts = messages.channel.browse;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="channels" context={space.name}>
      {/* A guest has no directory of channels: the list would hold only their own. Focus stays in the page when the
          role changes under it and the directory gives way to the notice. */}
      <FocusKeeper testId="channels-region">
        {seesWholeSpace(space.membership.role) ? (
          <ChannelBrowser space={space} />
        ) : (
          <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
            {messages.noAccess.channels}
          </Notice>
        )}
      </FocusKeeper>
    </ContentPage>
  );
}
